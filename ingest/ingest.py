#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
名刺画像取り込みスクリプト（ScanSnap -> Claude OCR -> GAS Web App）

ScanSnap が E:\\namecardscan に保存した名刺画像/PDFを走査し、
Claude (Anthropic API) で情報を抽出したうえで GAS Web App に送信する。
送信結果に応じてファイルを done/ または error/ に振り分ける。

使い方:
    python ingest.py --once            # 1回だけ走査（既定動作）
    python ingest.py --watch           # 60秒間隔で無限ループ（Ctrl+Cで終了）
    python ingest.py --dry-run         # GASに送らず抽出結果を標準出力に表示
    python ingest.py --file <path>     # 指定した1ファイルのみ処理
    python ingest.py --qr-backfill [--dry-run]   # 登録済み名刺のQR・SNSを読んで空欄だけ埋める
    python ingest.py --restore <before.csv> [--dry-run]   # --qr-backfill の変更を元に戻す
"""

from __future__ import annotations

import argparse
import base64
import gc
import hashlib
import io
import json
import logging
import os
import re
import shutil
import sys
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

import anthropic
import requests
from dotenv import load_dotenv
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))  # 同じフォルダの qr_links / qr_reader を読めるように
import qr_links  # noqa: E402
import qr_reader  # noqa: E402

try:
    import json_repair  # tool use が使えない場合の保険(壊れたJSONの修復)
except ImportError:  # pragma: no cover
    json_repair = None

try:
    import pymupdf  # PDFレンダリング用。ingest/README.mdの手順でインストールする。
except ImportError:  # pragma: no cover - 未インストール環境向けフォールバック
    pymupdf = None

# --------------------------------------------------------------------------
# 定数
# --------------------------------------------------------------------------

SCRIPT_DIR = Path(__file__).resolve().parent
ENV_PATH = SCRIPT_DIR / ".env"
STATE_PATH = SCRIPT_DIR / "state.json"
LOG_DIR = SCRIPT_DIR / "logs"
LOCK_PATH = SCRIPT_DIR / "ingest.lock"
LOCK_STALE_SECONDS = 2 * 60 * 60  # 2時間以上前のロックは破棄
MOVE_RETRY_COUNT = 6  # 使用中ファイル(WinError 32)の移動リトライ回数
MOVE_RETRY_SECONDS = 5

TARGET_EXTENSIONS = {".jpg", ".jpeg", ".png", ".pdf"}
WRITE_IN_PROGRESS_SECONDS = 10  # 書込中とみなすmtime猶予秒数
WATCH_INTERVAL_SECONDS = 60
IMAGE_SIZE_WARN_BYTES = 5 * 1024 * 1024  # 5MB

# 名刺画像(表裏サムネイル)の生成設定
CARD_IMAGE_LONG_EDGE_FULL = 1200
CARD_IMAGE_LONG_EDGE_THUMB = 320
CARD_IMAGE_QUALITY_FULL = 80
CARD_IMAGE_QUALITY_THUMB = 70
CARD_IMAGE_QUALITY_FALLBACKS = [80, 65, 50, 40]  # 合計サイズ超過時に順に下げる品質
CARD_IMAGE_TOTAL_SIZE_LIMIT = 1_000_000  # base64文字列の合計上限(バイト)
CARD_IMAGE_PDF_DPI = 150

# 一覧表示用サムネ(Eight風UI)の生成設定。表面のみ・幅基準でリサイズ(既存の表裏full/thumbとは別物)
LIST_THUMB_WIDTH = 480
LIST_THUMB_QUALITY = 70

# GAS に送る際にリトライしない（=最終的なエラーとして扱う）エラーコード
GAS_NON_RETRYABLE_ERRORS = {"auth", "missing_required", "locked"}

RETRY_DELAYS_SECONDS = [5, 15, 45]  # API呼び出し・GAS送信共通のリトライ間隔

MEDIA_TYPE_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".pdf": "application/pdf",
}

# 名刺JSONに期待するキー（GASに送るcardのうちOCR由来のもの）
CARD_KEYS = [
    "company", "name", "kana", "department", "title",
    "email", "tel", "mobile", "fax", "postal", "address", "url", "memo",
    "line", "instagram", "x", "facebook", "otherUrls",
]

SYSTEM_PROMPT = """\
あなたは名刺OCRの専門家です。与えられた名刺の画像またはPDFから情報を正確に抽出し、
record_card ツールを呼び出して結果を返してください。説明文は不要です。

ツールに渡す項目は次の通りです。
- company: 会社名
- name: 氏名（姓と名の間に半角スペースを1つ入れる）
- kana: ふりがな、またはローマ字表記（記載があれば）
- department: 部署名
- title: 役職
- email: メールアドレス
- tel: 電話番号（数字とハイフンのみ）
- mobile: 携帯電話番号（数字とハイフンのみ）
- fax: FAX番号（数字とハイフンのみ）
- postal: 郵便番号（"123-4567"形式）
- address: 住所（都道府県から書く）
- url: ウェブサイト（HP）のURL
- line: LINEの友だち追加URL（LINE IDだけが印刷されている場合は https://line.me/ti/p/~ID の形に）
- instagram: InstagramのアカウントURL（アイコン横のIDだけなら https://www.instagram.com/ID の形の完全なURLに）
- x: X（旧Twitter）のアカウントURL（IDだけなら https://x.com/ID の形の完全なURLに）
- facebook: FacebookのアカウントURL（IDだけなら https://www.facebook.com/ID の形の完全なURLに）
- otherUrls: 上記とウェブサイト以外のSNS・URL（YouTube・TikTok等）を改行区切りで
- memo: 名刺に書かれたその他の情報（資格、キャッチコピー等）を短くまとめる。上記項目に入れたものは memo に重複して書かない
- confidence: 抽出結果全体の確信度（0〜1の数値）
- notes: 読み取りに関する補足事項があれば記載する文字列（無ければ空文字）

ルール:
- 名刺に印刷されたSNSアカウント・URL・アイコン横のIDも読み取り、line / instagram / x / facebook / otherUrls / url に入れること。
- 日本語面と英語面の両方が写っている場合は、日本語表記の情報を優先すること。
- 読み取れない項目は空文字列にすること。
- PDFで複数ページが含まれる場合は、同一名刺の表面・裏面として情報を統合すること。
- 文字列中に二重引用符が含まれていても、そのまま値として渡して構いません（ツール入力として扱われます）。
"""

# 抽出結果を構造化して受け取るためのツール定義(tool_choiceで強制し、自前のjson.loadsを避ける)
CARD_TOOL_NAME = "record_card"
CARD_TOOL = {
    "name": CARD_TOOL_NAME,
    "description": "名刺から抽出した情報を記録する。読み取れない項目は空文字列にする。",
    "input_schema": {
        "type": "object",
        "properties": {
            **{k: {"type": "string"} for k in CARD_KEYS},
            "confidence": {"type": "number", "description": "抽出結果全体の確信度(0〜1)"},
            "notes": {"type": "string", "description": "読み取りに関する補足(無ければ空文字)"},
        },
        "required": CARD_KEYS + ["confidence", "notes"],
    },
}

USER_PROMPT = (
    "この名刺（画像またはPDF）から情報を抽出し、指定されたJSON形式で出力してください。"
    "PDFで複数ページがある場合は、同一名刺の表裏として1つの結果に統合してください。"
)


# --------------------------------------------------------------------------
# 設定
# --------------------------------------------------------------------------

@dataclass
class Config:
    """スクリプト全体の設定値。パスワード・APIキーはログに出さないこと。"""
    gas_url: str
    app_user: str
    app_pass: str
    watch_dir: Path
    model: str
    # 取込専用キー(GASのスクリプトプロパティ INGEST_KEY と同じ値)。値はログに出さない
    ingest_key: str = ""


def load_config() -> Config:
    """ingest/.env を読み込み、設定値を組み立てる。

    ANTHROPIC_API_KEY は python-dotenv がデフォルト(override=False)で
    既存の環境変数を上書きしないため、.env に無ければ既存の環境変数の値が
    そのまま使われる。Anthropic SDK 自体が os.environ から自動で読む。
    """
    load_dotenv(dotenv_path=ENV_PATH, override=False)

    gas_url = os.environ.get("GAS_URL", "").strip()
    app_user = os.environ.get("APP_USER", "")
    app_pass = os.environ.get("APP_PASS", "")
    watch_dir = Path(os.environ.get("WATCH_DIR", r"E:\namecardscan"))
    model = os.environ.get("MODEL", "claude-sonnet-4-6").strip() or "claude-sonnet-4-6"
    ingest_key = os.environ.get("INGEST_KEY", "").strip()

    return Config(
        gas_url=gas_url,
        app_user=app_user,
        app_pass=app_pass,
        watch_dir=watch_dir,
        model=model,
        ingest_key=ingest_key,
    )


# --------------------------------------------------------------------------
# ロギング
# --------------------------------------------------------------------------

def setup_logging() -> logging.Logger:
    """ingest/logs/ingest_YYYYMMDD.log と標準出力の両方にログを出す。"""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    log_file = LOG_DIR / f"ingest_{datetime.now().strftime('%Y%m%d')}.log"

    logger = logging.getLogger("ingest")
    logger.setLevel(logging.INFO)
    logger.propagate = False

    if not logger.handlers:
        formatter = logging.Formatter(
            fmt="%(asctime)s [%(levelname)s] %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )

        file_handler = logging.FileHandler(log_file, encoding="utf-8")
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

        stream_handler = logging.StreamHandler(sys.stdout)
        stream_handler.setFormatter(formatter)
        logger.addHandler(stream_handler)

    return logger


# --------------------------------------------------------------------------
# 対象ファイルの走査
# --------------------------------------------------------------------------

def is_target_file(path: Path) -> bool:
    """拡張子が対象(.jpg/.jpeg/.png/.pdf、大文字小文字無視)かどうか。"""
    return path.suffix.lower() in TARGET_EXTENSIONS


def list_target_files(watch_dir: Path) -> list[Path]:
    """watch_dir 直下（再帰しない）の対象ファイルを名前順で返す。

    done/ や error/ はサブディレクトリなので、直下のみを見る glob("*") で
    自然に除外される。
    """
    if not watch_dir.exists():
        return []
    files = [p for p in watch_dir.glob("*") if p.is_file() and is_target_file(p)]
    return sorted(files, key=lambda p: p.name)


def is_file_writing(path: Path) -> bool:
    """mtimeが現在時刻から10秒以内なら書込中とみなす。"""
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return True
    return (time.time() - mtime) < WRITE_IN_PROGRESS_SECONDS


# --------------------------------------------------------------------------
# 処理済み管理 (state.json)
# --------------------------------------------------------------------------

def load_state(state_path: Path) -> dict[str, Any]:
    """state.jsonを読み込む。存在しない/壊れている場合は空の状態を返す。"""
    if not state_path.exists():
        return {"files": {}}
    try:
        with open(state_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if "files" not in data:
            data["files"] = {}
        return data
    except (OSError, json.JSONDecodeError):
        return {"files": {}}


def save_state(state_path: Path, state: dict[str, Any]) -> None:
    """state.jsonを一時ファイル経由でアトミックに書き込む。"""
    tmp_path = state_path.with_suffix(".json.tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, state_path)


def sha256_of_file(path: Path) -> str:
    """ファイルのSHA256ハッシュ値(16進文字列)を計算する。"""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


# --------------------------------------------------------------------------
# Claude による名刺抽出
# --------------------------------------------------------------------------

class ExtractionError(Exception):
    """名刺抽出に失敗したことを表す例外。raw_textにAPIの生レスポンスを保持する。"""

    def __init__(self, message: str, raw_text: str = ""):
        super().__init__(message)
        self.raw_text = raw_text


def build_content_block(path: Path) -> dict[str, Any]:
    """画像またはPDFファイルからAnthropic APIに渡すcontentブロックを組み立てる。"""
    ext = path.suffix.lower()
    media_type = MEDIA_TYPE_BY_EXT.get(ext)
    if media_type is None:
        raise ExtractionError(f"未対応の拡張子です: {ext}")

    size = path.stat().st_size
    if media_type.startswith("image/") and size > IMAGE_SIZE_WARN_BYTES:
        # Pillowに依存せずそのまま送る。API側の制限に掛かればエラーとして扱われる。
        logging.getLogger("ingest").info(
            "画像サイズが5MBを超えています(%d bytes)。そのまま送信します: %s",
            size, path.name,
        )

    with open(path, "rb") as f:
        data_b64 = base64.standard_b64encode(f.read()).decode("ascii")

    block_type = "document" if media_type == "application/pdf" else "image"
    return {
        "type": block_type,
        "source": {
            "type": "base64",
            "media_type": media_type,
            "data": data_b64,
        },
    }


def _prepare_pil_image(img: Image.Image) -> Image.Image:
    """EXIFの回転を反映し、RGBA/PなどをRGBに変換する。"""
    img = ImageOps.exif_transpose(img)
    if img.mode != "RGB":
        img = img.convert("RGB")
    return img


def _iter_card_page_images(path: Path):
    """_load_card_page_images と同じページ(画像は1枚、PDFは最大2ページ)を、1枚ずつ読んで返すジェネレータ。

    呼び出し側が1枚ごとに破棄できるよう、全ページを同時にメモリへ載せない(メモリ対策)。
    PDFはページごとにファイルを開閉する。
    """
    ext = path.suffix.lower()
    if ext in (".jpg", ".jpeg", ".png"):
        with Image.open(path) as im:
            if ext in (".jpg", ".jpeg"):
                try:
                    im.draft("RGB", (2400, 2400))  # JPEGは縮小デコード(QR読取は長辺2000pxまでで足りる)
                except Exception:
                    pass
            im.load()
            page = _prepare_pil_image(im)
        yield page
        return
    if ext == ".pdf":
        if pymupdf is None:
            raise RuntimeError("pymupdfが未インストールのためPDFから画像を生成できません")
        zoom = CARD_IMAGE_PDF_DPI / 72.0
        with pymupdf.open(str(path)) as doc:
            n_pages = min(2, doc.page_count)
        for page_index in range(n_pages):
            with pymupdf.open(str(path)) as doc:
                pix = doc.load_page(page_index).get_pixmap(matrix=pymupdf.Matrix(zoom, zoom))
                mode = "RGBA" if pix.alpha else "RGB"
                pil_img = Image.frombytes(mode, (pix.width, pix.height), pix.samples)
                del pix
            yield _prepare_pil_image(pil_img)
        return
    raise ValueError(f"未対応の拡張子です: {ext}")


def _load_card_page_images(path: Path) -> list[Image.Image]:
    """名刺ファイルからページ画像(PIL Image)のリストを返す。

    画像(jpg/jpeg/png)は表面のみの1枚、PDFは1ページ目=表面・2ページ目=裏面として
    最大2枚を返す(3ページ目以降は無視する)。
    """
    ext = path.suffix.lower()
    if ext in (".jpg", ".jpeg", ".png"):
        with Image.open(path) as im:
            im.load()
            return [_prepare_pil_image(im)]

    if ext == ".pdf":
        if pymupdf is None:
            raise RuntimeError("pymupdfが未インストールのためPDFから画像を生成できません")
        zoom = CARD_IMAGE_PDF_DPI / 72.0
        matrix = pymupdf.Matrix(zoom, zoom)
        images: list[Image.Image] = []
        with pymupdf.open(str(path)) as doc:
            for page_index in range(min(2, doc.page_count)):
                page = doc.load_page(page_index)
                pix = page.get_pixmap(matrix=matrix)
                mode = "RGBA" if pix.alpha else "RGB"
                pil_img = Image.frombytes(mode, (pix.width, pix.height), pix.samples)
                images.append(_prepare_pil_image(pil_img))
        return images

    raise ValueError(f"未対応の拡張子です: {ext}")


def _resize_to_long_edge(img: Image.Image, long_edge: int) -> Image.Image:
    """長辺がlong_edge以下になるよう縮小する(既に小さければそのまま)。"""
    width, height = img.size
    scale = long_edge / max(width, height)
    if scale >= 1:
        return img
    new_size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return img.resize(new_size, Image.LANCZOS)


def _encode_jpeg_b64(img: Image.Image, quality: int) -> str:
    """PIL画像をJPEGエンコードし、標準base64文字列(dataプレフィックスなし)で返す。"""
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return base64.standard_b64encode(buf.getvalue()).decode("ascii")


def _render_card_side(img: Image.Image, quality: int, thumb_quality: int) -> dict[str, str]:
    """1面(表 or 裏)分の full/thumb base64 を生成する。"""
    full_img = _resize_to_long_edge(img, CARD_IMAGE_LONG_EDGE_FULL)
    thumb_img = _resize_to_long_edge(img, CARD_IMAGE_LONG_EDGE_THUMB)
    return {
        "full": _encode_jpeg_b64(full_img, quality),
        "thumb": _encode_jpeg_b64(thumb_img, thumb_quality),
    }


def _resize_to_width(img: Image.Image, width: int) -> Image.Image:
    """幅がwidth以下になるよう縮小する(既に小さければそのまま)。高さはアスペクト比を保持。"""
    w, h = img.size
    if w <= width:
        return img
    scale = width / w
    new_size = (width, max(1, round(h * scale)))
    return img.resize(new_size, Image.LANCZOS)


def build_list_thumb_b64(path: Path) -> Optional[str]:
    """一覧表示用サムネ(表面のみ・幅480px・JPEG品質70)のbase64を生成する。

    画像/PDFの読み込みに失敗した場合はNoneを返し、警告ログのみ出す
    (カード登録自体は続行させるため、ここでは例外を送出しない)。
    """
    logger = logging.getLogger("ingest")
    try:
        pages = _load_card_page_images(path)
        if not pages:
            return None
        thumb_img = _resize_to_width(pages[0], LIST_THUMB_WIDTH)
        return _encode_jpeg_b64(thumb_img, LIST_THUMB_QUALITY)
    except Exception as exc:
        logger.warning("一覧用サムネの生成に失敗しました(カード登録は続行します): %s: %s", path.name, exc)
        return None


def _card_images_total_size(images: dict[str, dict[str, str]]) -> int:
    """imagesに含まれるbase64文字列の合計文字数(≒バイト数)を返す。"""
    return sum(len(v) for side in images.values() for v in side.values())


def build_card_images(path: Path) -> Optional[dict[str, dict[str, str]]]:
    """名刺ファイルから表裏の縮小画像(base64)を組み立てる。

    戻り値: {"front": {"full": b64, "thumb": b64}, "back": {...}}(裏面がある場合のみback付き)。
    画像/PDFの読み込みや変換に失敗した場合はNoneを返し、警告ログのみ出す
    (カード登録自体は続行させるため、ここでは例外を送出しない)。
    """
    logger = logging.getLogger("ingest")
    try:
        pages = _load_card_page_images(path)
    except Exception as exc:
        logger.warning("名刺画像の生成に失敗しました(カード登録は続行します): %s: %s", path.name, exc)
        return None

    if not pages:
        return None

    side_names = ["front", "back"]
    raw_pages = list(zip(side_names, pages[:2]))

    images: Optional[dict[str, dict[str, str]]] = None
    try:
        for quality in CARD_IMAGE_QUALITY_FALLBACKS:
            thumb_quality = min(CARD_IMAGE_QUALITY_THUMB, quality)
            images = {
                side_name: _render_card_side(page_img, quality, thumb_quality)
                for side_name, page_img in raw_pages
            }
            if _card_images_total_size(images) <= CARD_IMAGE_TOTAL_SIZE_LIMIT:
                break

        if images is not None and _card_images_total_size(images) > CARD_IMAGE_TOTAL_SIZE_LIMIT:
            if "back" in images:
                images["back"].pop("full", None)
        if images is not None and _card_images_total_size(images) > CARD_IMAGE_TOTAL_SIZE_LIMIT:
            images.pop("back", None)
    except Exception as exc:
        logger.warning("名刺画像の生成に失敗しました(カード登録は続行します): %s: %s", path.name, exc)
        return None

    return images


def strip_json_fence(text: str) -> str:
    """```json ... ``` のようなコードフェンスを剥がし、{ }の範囲を切り出す。"""
    stripped = text.strip()
    stripped = re.sub(r"^```(?:json)?\s*\n?", "", stripped)
    stripped = re.sub(r"\n?```\s*$", "", stripped)
    stripped = stripped.strip()

    start = stripped.find("{")
    end = stripped.rfind("}")
    if start == -1 or end == -1 or end < start:
        return stripped
    return stripped[start:end + 1]


def is_retryable_anthropic_error(exc: Exception) -> bool:
    """429/5xx または接続エラーであればリトライ対象と判定する。"""
    if isinstance(exc, anthropic.APIConnectionError):
        return True
    if isinstance(exc, anthropic.APIStatusError):
        return exc.status_code == 429 or exc.status_code >= 500
    return False


def call_claude(
    client: anthropic.Anthropic, model: str, content_block: dict[str, Any],
    system: str = SYSTEM_PROMPT, tool: Optional[dict[str, Any]] = None, user_prompt: str = USER_PROMPT,
) -> Any:
    """Claudeに1回だけリクエストを送る。tool use(record_card)を強制し、その input(dict)を返す。

    tool_use ブロックが無い場合はテキスト(str)を返す(呼び出し側で修復付きパースを試みる)。
    stop_reasonがrefusalの場合はExtractionErrorを送出する。
    """
    tool = tool or CARD_TOOL
    tool_name = tool["name"]
    resp = client.messages.create(
        model=model,
        max_tokens=2048,
        system=system,
        tools=[tool],
        tool_choice={"type": "tool", "name": tool_name},
        messages=[{
            "role": "user",
            "content": [content_block, {"type": "text", "text": user_prompt}],
        }],
    )

    if resp.stop_reason == "refusal":
        raise ExtractionError("refusal")

    for blk in resp.content:
        if blk.type == "tool_use" and getattr(blk, "name", tool_name) == tool_name:
            return blk.input
    return "".join(blk.text for blk in resp.content if blk.type == "text")


def call_claude_with_retry(client: anthropic.Anthropic, model: str, content_block: dict[str, Any], **kwargs: Any) -> Any:
    """Claude呼び出しを最大3回までリトライする(429/5xx/接続エラーのみ)。

    SDK自体もmax_retries=2で内部リトライするため、ここでの追加リトライは
    ネットワーク瞬断など長めの障害に対する保険。
    """
    logger = logging.getLogger("ingest")
    last_exc: Optional[Exception] = None

    for attempt in range(len(RETRY_DELAYS_SECONDS)):
        try:
            return call_claude(client, model, content_block, **kwargs)
        except ExtractionError:
            raise  # refusalなどはリトライしない
        except (anthropic.APIStatusError, anthropic.APIConnectionError) as exc:
            last_exc = exc
            if not is_retryable_anthropic_error(exc):
                raise ExtractionError(f"API呼び出しに失敗しました: {exc}") from exc
            if attempt < len(RETRY_DELAYS_SECONDS) - 1:
                delay = RETRY_DELAYS_SECONDS[attempt]
                logger.info("Claude API呼び出しに失敗。%d秒後にリトライします(%d/%d)", delay, attempt + 1, len(RETRY_DELAYS_SECONDS))
                time.sleep(delay)

    raise ExtractionError(f"API呼び出しに失敗しました(リトライ上限): {last_exc}") from last_exc


def parse_json_text(raw_text: str) -> Any:
    """テキスト応答をJSONとして読む(tool useが使えなかった場合の保険)。失敗時は json-repair で修復を試みる。"""
    json_text = strip_json_fence(raw_text)
    try:
        return json.loads(json_text)
    except json.JSONDecodeError as exc:
        if json_repair is not None:
            try:
                repaired = json_repair.loads(json_text)
                if isinstance(repaired, dict) and repaired:
                    return repaired
            except Exception:  # 修復も失敗した場合は元の例外を報告する
                pass
        raise ExtractionError(f"JSONパースに失敗しました: {exc}", raw_text=raw_text) from exc


def extract_card_from_file(client: anthropic.Anthropic, model: str, path: Path) -> tuple[Optional[dict[str, Any]], str]:
    """名刺ファイルからClaudeで情報を抽出する。

    戻り値: (抽出結果の辞書 または None, APIの生レスポンステキスト)
    name(氏名)が空、JSONパース失敗の場合はExtractionErrorを送出する。
    """
    content_block = build_content_block(path)

    raw_text = ""
    try:
        result = call_claude_with_retry(client, model, content_block)
    except ExtractionError as exc:
        exc.raw_text = exc.raw_text or raw_text
        raise

    if isinstance(result, dict):
        # tool use の input は既にパース済み。ログ用に文字列化して保持する
        parsed = result
        raw_text = json.dumps(result, ensure_ascii=False)
    else:
        raw_text = result or ""
        if not raw_text.strip():
            raise ExtractionError("Claudeからのレスポンスが空です", raw_text=raw_text)
        parsed = parse_json_text(raw_text)

    if not isinstance(parsed, dict):
        raise ExtractionError("Claudeの応答がJSONオブジェクトではありません", raw_text=raw_text)

    # 会社名なしの名刺(個人事業主・セラピスト等)も登録する。必須は氏名のみ
    name = str(parsed.get("name") or "").strip()
    if not name:
        raise ExtractionError("nameが空です(氏名を読み取れませんでした)", raw_text=raw_text)

    return parsed, raw_text


# --------------------------------------------------------------------------
# GAS への送信
# --------------------------------------------------------------------------

class GasError(Exception):
    """GASへの送信に失敗したことを表す例外。"""


# attachImages固有の「リトライしても無駄」なエラー(共通のauth/missing_requiredに追加)
ATTACH_IMAGES_NON_RETRYABLE_ERRORS = GAS_NON_RETRYABLE_ERRORS | {"not_found", "no_images"}


def post_gas(
    cfg: Config,
    action: str,
    payload: dict[str, Any],
    non_retryable_errors: Optional[set[str]] = None,
) -> dict[str, Any]:
    """GAS Web Appにaction/payloadを送信し、レスポンスのJSONを返す共通関数。

    最大3回リトライする。ただしGASが返すerrorがnon_retryable_errors(既定は
    GAS_NON_RETRYABLE_ERRORS)に含まれる場合はリトライせず、その時点で例外を送出する。
    """
    logger = logging.getLogger("ingest")
    if non_retryable_errors is None:
        non_retryable_errors = GAS_NON_RETRYABLE_ERRORS

    body_dict: dict[str, Any] = {"action": action}
    if cfg.ingest_key:
        body_dict["ingestKey"] = cfg.ingest_key
    # 移行期間の互換: ID/パスがあれば併せて送る(GAS側にINGEST_KEY設定後は不要)
    if cfg.app_user and cfg.app_pass:
        body_dict["user"] = cfg.app_user
        body_dict["pass"] = cfg.app_pass
    body_dict.update(payload)
    body = json.dumps(body_dict, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "text/plain;charset=utf-8"}

    last_error = "不明なエラー"

    for attempt in range(len(RETRY_DELAYS_SECONDS)):
        try:
            resp = requests.post(cfg.gas_url, data=body, headers=headers, timeout=60)
        except requests.RequestException as exc:
            last_error = f"通信エラー: {exc}"
        else:
            if resp.status_code != 200:
                last_error = f"HTTPステータス異常: {resp.status_code}"
            else:
                try:
                    result = resp.json()
                except ValueError:
                    last_error = "レスポンスのJSONパースに失敗"
                else:
                    if result.get("ok"):
                        return result
                    error_code = result.get("error", "")
                    if error_code in non_retryable_errors:
                        raise GasError(f"GASエラー(リトライ不要): {error_code}")
                    last_error = f"GASエラー: {error_code or result}"

        if attempt < len(RETRY_DELAYS_SECONDS) - 1:
            delay = RETRY_DELAYS_SECONDS[attempt]
            logger.info("GAS送信に失敗。%d秒後にリトライします(%d/%d): %s", delay, attempt + 1, len(RETRY_DELAYS_SECONDS), last_error)
            time.sleep(delay)

    raise GasError(f"GAS送信に失敗しました(リトライ上限): {last_error}")


def send_to_gas(cfg: Config, card: dict[str, Any]) -> dict[str, Any]:
    """GAS Web Appにカード情報を送信し、レスポンスのJSONを返す(action=addCard)。

    最大3回リトライする。ただしGASが返すerrorが"auth"や"missing_required"の
    場合はリトライせず、その時点で例外を送出する。
    """
    return post_gas(cfg, "addCard", {"card": card})


# --------------------------------------------------------------------------
# ファイル移動
# --------------------------------------------------------------------------

def unique_dest_path(dest_dir: Path, filename: str) -> Path:
    """移動先に同名ファイルがあれば _1, _2 ... を付けて重複を避ける。"""
    dest_dir.mkdir(parents=True, exist_ok=True)
    candidate = dest_dir / filename
    if not candidate.exists():
        return candidate

    stem = Path(filename).stem
    suffix = Path(filename).suffix
    i = 1
    while True:
        candidate = dest_dir / f"{stem}_{i}{suffix}"
        if not candidate.exists():
            return candidate
        i += 1


class MoveBusyError(Exception):
    """ファイルが他プロセスに使用中で移動できなかったことを表す例外。移動元は変更されない。"""


def safe_move(src: Path, dest: Path) -> None:
    """os.replace で移動する。WinError 32(使用中)は MOVE_RETRY_SECONDS 秒おきに最大 MOVE_RETRY_COUNT 回リトライ。

    shutil.move は rename失敗時にコピー→削除へフォールバックして複製を残すため使わない。
    最終的に失敗した場合は MoveBusyError を送出し、移動先には何も残さない。
    """
    logger = logging.getLogger("ingest")
    for attempt in range(MOVE_RETRY_COUNT):
        try:
            os.replace(str(src), str(dest))
            return
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (32, 5, None):
                raise
            if attempt < MOVE_RETRY_COUNT - 1:
                logger.info("ファイル使用中のため%d秒後に移動をリトライします(%d/%d): %s",
                            MOVE_RETRY_SECONDS, attempt + 1, MOVE_RETRY_COUNT, src.name)
                time.sleep(MOVE_RETRY_SECONDS)
    raise MoveBusyError(f"使用中のため移動できませんでした: {src.name}")


def move_to_done(path: Path, watch_dir: Path, duplicate: bool, now: datetime) -> Path:
    """成功したファイルを WATCH_DIR/done/YYYYMM/ に移動する。"""
    yyyymm = now.strftime("%Y%m")
    dest_dir = watch_dir / "done" / yyyymm
    filename = f"dup_{path.name}" if duplicate else path.name
    dest = unique_dest_path(dest_dir, filename)
    safe_move(path, dest)
    return dest


def move_to_error(path: Path, watch_dir: Path, reason: str, raw_text: str, now: datetime) -> Path:
    """失敗したファイルを WATCH_DIR/error/ に移動し、同名+.logを残す。"""
    dest_dir = watch_dir / "error"
    dest = unique_dest_path(dest_dir, path.name)
    safe_move(path, dest)

    log_path = dest.with_suffix(dest.suffix + ".log")
    log_lines = [
        f"日時: {now.strftime('%Y-%m-%d %H:%M:%S')}",
        f"理由: {reason}",
        "生レスポンス(先頭2000文字):",
        (raw_text or "")[:2000],
    ]
    with open(log_path, "w", encoding="utf-8") as f:
        f.write("\n".join(log_lines) + "\n")

    return dest


# --------------------------------------------------------------------------
# 多重起動ロック
# --------------------------------------------------------------------------

def _pid_alive(pid: int) -> bool:
    """PIDのプロセスが生存しているか。Windowsでは os.kill(pid, 0) が TerminateProcess になるため使わない。"""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            if not ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == STILL_ACTIVE
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def acquire_lock(lock_path: Path = LOCK_PATH) -> bool:
    """ロックファイルを排他作成する。実行中の別プロセスがあれば False(=スキップ)。

    PIDが死んでいる／2時間以上前のロックは破棄して続行する。
    """
    logger = logging.getLogger("ingest")
    for _ in range(2):
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            pid = 0
            started = 0.0
            try:
                parts = lock_path.read_text(encoding="utf-8").split()
                pid = int(parts[0])
                started = float(parts[1])
            except (OSError, ValueError, IndexError):
                pass
            try:
                age = time.time() - (started or lock_path.stat().st_mtime)
            except OSError:
                age = LOCK_STALE_SECONDS
            if pid and _pid_alive(pid) and age < LOCK_STALE_SECONDS:
                logger.info("実行中のためスキップします(PID=%d)", pid)
                return False
            logger.info("古いロックを破棄します(PID=%s, 経過%d秒)", pid, int(age))
            try:
                lock_path.unlink()
            except FileNotFoundError:
                pass
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"{os.getpid()} {time.time():.0f}\n")
        return True
    return False


def release_lock(lock_path: Path = LOCK_PATH) -> None:
    """自分のPIDのロックだけを削除する。"""
    try:
        parts = lock_path.read_text(encoding="utf-8").split()
        if parts and int(parts[0]) == os.getpid():
            lock_path.unlink()
    except (OSError, ValueError):
        pass


# --------------------------------------------------------------------------
# 1ファイルの処理
# --------------------------------------------------------------------------

def read_qr_payloads(path: Path) -> list[str]:
    """名刺ファイル(表裏/PDFの全ページ)のQRを読む。失敗しても空リスト(取込は止めない)。"""
    try:
        return qr_reader.decode_qr_file(path, _iter_card_page_images)
    except Exception:
        return []


def process_file(
    client: anthropic.Anthropic,
    cfg: Config,
    state: dict[str, Any],
    path: Path,
    dry_run: bool,
    skip_write_check: bool,
) -> str:
    """1ファイルを処理する。戻り値は 'ok' | 'dup' | 'error' | 'skip'。"""
    logger = logging.getLogger("ingest")

    if not skip_write_check and is_file_writing(path):
        logger.info("skip | %s | 書込中のため次回", path.name)
        return "skip"

    file_hash = sha256_of_file(path)
    now = datetime.now()
    if not dry_run and file_hash in state["files"]:
        prev = state["files"][file_hash]
        prev_result = prev.get("result")
        if prev_result in ("ok", "dup"):
            # 同一内容のファイルは Claude/GAS を呼ばず、重複として done/ に退避する
            # （監視フォルダに残り続けて毎回スキップされるのを防ぐ）
            move_to_done(path, cfg.watch_dir, True, now)
            logger.info("dup | %s | 同一ファイル(sha256一致)のため再処理せず done/dup_ へ移動 | row=%s",
                        path.name, prev.get("row"))
            return "dup"
        # 以前 error だったものは再処理する（error/ から戻された場合を想定）
        logger.info("retry | %s | 以前の結果=%s のため再処理します", path.name, prev_result)

    mtime = path.stat().st_mtime
    file_size = path.stat().st_size
    scanned_at = datetime.fromtimestamp(mtime).isoformat(timespec="seconds")

    def record_state(result: str, row: Optional[int]) -> None:
        state["files"][file_hash] = {
            "name": path.name, "size": file_size,
            "mtime": mtime, "sha256": file_hash,
            "result": result, "row": row, "at": now.isoformat(timespec="seconds"),
        }

    try:
        parsed, raw_text = extract_card_from_file(client, cfg.model, path)
    except ExtractionError as exc:
        reason = str(exc)
        logger.info("error | %s | 抽出失敗: %s", path.name, reason)
        if not dry_run:
            move_to_error(path, cfg.watch_dir, reason, exc.raw_text, now)
            record_state("error", None)
        return "error"

    card = {key: str(parsed.get(key) or "") for key in CARD_KEYS}
    card["source_file"] = path.name
    card["scanned_at"] = scanned_at
    card["batch_id"] = "scan-" + now.strftime("%Y%m%d")

    # 名刺のQRコードを読み、あれば QR 優先でマージする(失敗しても取込は止めない。ログは件数のみ)
    payloads = read_qr_payloads(path)
    logger.info("QR %d件 | %s", len(payloads), path.name)
    if payloads:
        try:
            card = qr_links.merge_qr_into_card(card, payloads)
        except Exception as exc:
            logger.info("QRのマージに失敗(取込は継続): %s", type(exc).__name__)

    images = build_card_images(path)
    if images is not None:
        card["images"] = images

    if dry_run:
        print(json.dumps(parsed, ensure_ascii=False, indent=2))
        if images is not None:
            # 画像本体は表示せず、base64文字列の長さ(バイト数相当)だけ出す
            sizes = {side: {k: len(v) for k, v in sides.items()} for side, sides in images.items()}
            print(json.dumps({"images_base64_length": sizes}, ensure_ascii=False, indent=2))
        # 一覧用サムネの生成・送信はdry-runではスキップする(件数のみ後段でまとめて報告)
        logger.info("ok(dry-run) | %s | %s | %s | title=%s | confidence=%s | listThumb=生成・送信スキップ",
                    path.name, card["company"], card["name"], card["title"] or "(空)", parsed.get("confidence", "?"))
        return "ok"

    list_thumb_b64 = build_list_thumb_b64(path)
    if list_thumb_b64:
        card["listThumb"] = list_thumb_b64

    try:
        result = send_to_gas(cfg, card)
    except GasError as exc:
        reason = str(exc)
        logger.info("error | %s | GAS送信失敗: %s", path.name, reason)
        move_to_error(path, cfg.watch_dir, reason, raw_text, now)
        record_state("error", None)
        return "error"

    duplicate = bool(result.get("duplicate"))
    row = result.get("row")
    move_to_done(path, cfg.watch_dir, duplicate, now)

    status = "dup" if duplicate else "ok"
    logger.info("%s | %s | %s | %s | row=%s | title=%s | confidence=%s | thumb=%s",
                status, path.name, card["company"], card["name"], row, card["title"] or "(空)",
                parsed.get("confidence", "?"), "送信(thumbFileIdはGASが記録)" if list_thumb_b64 else "なし")

    record_state(status, row)
    return status


# --------------------------------------------------------------------------
# 走査ループ
# --------------------------------------------------------------------------

def run_scan_once(client: anthropic.Anthropic, cfg: Config, dry_run: bool) -> bool:
    """WATCH_DIR直下を1回走査して処理する。戻り値: 抽出に失敗したファイルが1件でもあればFalse。"""
    logger = logging.getLogger("ingest")
    state = load_state(STATE_PATH)
    files = list_target_files(cfg.watch_dir)

    if not files:
        logger.info("対象ファイルはありません: %s", cfg.watch_dir)
        return True

    all_ok = True
    ok_count = 0
    for path in files:
        try:
            result = process_file(client, cfg, state, path, dry_run=dry_run, skip_write_check=False)
        except MoveBusyError as exc:  # 使用中: 移動も state 記録もせず次回に回す
            logger.warning("skip | %s | %s(次回の実行で再処理します)", path.name, exc)
            result = "skip"
        except Exception as exc:  # 予期しない例外はログに残して次のファイルへ
            logger.exception("予期しないエラー: %s: %s", path.name, exc)
            result = "error"
        if result == "error":
            all_ok = False
        elif result == "skip":
            continue
        elif result == "ok":
            ok_count += 1

    if dry_run:
        logger.info("dry-run: 一覧用サムネ生成対象 %d件（生成・送信は行っていません）", ok_count)

    if not dry_run:
        save_state(STATE_PATH, state)

    return all_ok


def run_watch(client: anthropic.Anthropic, cfg: Config) -> None:
    """60秒間隔で無限ループし、Ctrl+Cで終了する。"""
    logger = logging.getLogger("ingest")
    logger.info("監視モードを開始します: %s (間隔=%d秒)", cfg.watch_dir, WATCH_INTERVAL_SECONDS)
    try:
        while True:
            run_scan_once(client, cfg, dry_run=False)
            time.sleep(WATCH_INTERVAL_SECONDS)
    except KeyboardInterrupt:
        logger.info("Ctrl+Cを検知したため監視モードを終了します")


def run_single_file(client: anthropic.Anthropic, cfg: Config, file_path: Path, dry_run: bool) -> bool:
    """--file指定時の単一ファイル処理。戻り値: 成功したかどうか。"""
    logger = logging.getLogger("ingest")
    if not file_path.exists():
        logger.error("ファイルが見つかりません: %s", file_path)
        return False
    if not is_target_file(file_path):
        logger.error("対象外の拡張子です: %s", file_path)
        return False

    state = load_state(STATE_PATH)
    try:
        result = process_file(client, cfg, state, file_path, dry_run=dry_run, skip_write_check=True)
    except Exception as exc:
        logger.exception("予期しないエラー: %s: %s", file_path.name, exc)
        return False

    if not dry_run:
        save_state(STATE_PATH, state)

    return result in ("ok", "dup")


# --------------------------------------------------------------------------
# バックフィル(画像未登録の名刺にscan元ファイルから画像を後付けする)
# --------------------------------------------------------------------------

_NUMBERED_SUFFIX_RE = re.compile(r"_(\d+)$")


def _find_source_file(watch_dir: Path, source_file: str) -> Optional[Path]:
    """sourceFileに対応する実ファイルを WATCH_DIR/done/**(再帰) と WATCH_DIR/error/ から探す。

    完全一致を優先し、無ければ unique_dest_path が付けた連番(stem_N.suffix)も候補にする。
    dup_ 接頭辞のファイル(重複扱いで退避されたもの)は対象外。
    見つからなければNoneを返す。
    """
    if not source_file:
        return None

    done_dir = watch_dir / "done"
    error_dir = watch_dir / "error"

    candidates: list[Path] = []
    if done_dir.exists():
        candidates.extend(p for p in done_dir.rglob("*") if p.is_file())
    if error_dir.exists():
        candidates.extend(p for p in error_dir.glob("*") if p.is_file())
    candidates = [p for p in candidates if not p.name.startswith("dup_")]

    for p in candidates:
        if p.name == source_file:
            return p

    stem = Path(source_file).stem
    suffix = Path(source_file).suffix
    numbered: list[tuple[int, Path]] = []
    for p in candidates:
        if p.suffix != suffix or not p.stem.startswith(stem + "_"):
            continue
        m = _NUMBERED_SUFFIX_RE.search(p.stem[len(stem):])
        if m:
            numbered.append((int(m.group(1)), p))
    if numbered:
        numbered.sort(key=lambda t: t[0])
        return numbered[0][1]

    return None


def run_backfill_images(cfg: Config, dry_run: bool) -> bool:
    """GASのcardsWithoutImageを取得し、見つかったscan元ファイルから画像をattachImagesで紐付ける。

    戻り値: 失敗(見つからない/attachImages失敗)が1件もなければTrue。
    """
    logger = logging.getLogger("ingest")

    try:
        result = post_gas(cfg, "cardsWithoutImage", {})
    except GasError as exc:
        logger.error("バックフィル対象の取得に失敗しました: %s", exc)
        return False

    items = result.get("data", {}).get("items", [])
    if not items:
        logger.info("バックフィル対象はありません")
        return True

    resolved: list[tuple[dict[str, Any], Optional[Path]]] = []
    for item in items:
        source_file = str(item.get("sourceFile", ""))
        found = _find_source_file(cfg.watch_dir, source_file)
        resolved.append((item, found))

    found_count = sum(1 for _, p in resolved if p is not None)
    missing_count = len(resolved) - found_count

    if dry_run:
        logger.info("対象 %d件 / 紐付け可能 %d件 / 見つからない %d件", len(resolved), found_count, missing_count)
        for item, path in resolved:
            contact_id = item.get("contactId", "")
            source_file = item.get("sourceFile", "")
            if path is not None:
                logger.info("  found   | %s | %s | %s", contact_id, source_file, path)
            else:
                logger.info("  missing | %s | %s | (未検出)", contact_id, source_file)
        return True

    success_count = 0
    fail_count = 0
    for item, path in resolved:
        contact_id = str(item.get("contactId", ""))
        source_file = item.get("sourceFile", "")

        if path is None:
            logger.info("skip | %s | %s | ファイルが見つかりません", contact_id, source_file)
            fail_count += 1
            continue

        images = build_card_images(path)
        if images is None:
            logger.info("skip | %s | %s | 画像の生成に失敗しました", contact_id, source_file)
            fail_count += 1
            continue

        try:
            post_gas(
                cfg, "attachImages",
                {"contactId": contact_id, "images": images},
                non_retryable_errors=ATTACH_IMAGES_NON_RETRYABLE_ERRORS,
            )
        except GasError as exc:
            logger.info("error | %s | %s | attachImages失敗: %s", contact_id, source_file, exc)
            fail_count += 1
            continue

        logger.info("ok | %s | %s", contact_id, source_file)
        success_count += 1

    logger.info("バックフィル完了(画像): 成功 %d件 / 失敗 %d件", success_count, fail_count)
    return fail_count == 0


def run_backfill_thumbs(cfg: Config, dry_run: bool) -> bool:
    """GASのcardsWithoutThumbを取得し、見つかったscan元ファイルから一覧用サムネをsetThumbで書き戻す。

    戻り値: 失敗(見つからない/setThumb失敗)が1件もなければTrue。
    """
    logger = logging.getLogger("ingest")

    try:
        result = post_gas(cfg, "cardsWithoutThumb", {})
    except GasError as exc:
        logger.error("サムネバックフィル対象の取得に失敗しました: %s", exc)
        return False

    items = result.get("data", {}).get("items", [])
    if not items:
        logger.info("サムネバックフィル対象はありません")
        return True

    resolved: list[tuple[dict[str, Any], Optional[Path]]] = []
    for item in items:
        source_file = str(item.get("sourceFile", ""))
        found = _find_source_file(cfg.watch_dir, source_file)
        resolved.append((item, found))

    found_count = sum(1 for _, p in resolved if p is not None)
    missing_count = len(resolved) - found_count

    if dry_run:
        logger.info("サムネ未設定 %d件 / 生成対象(見つかった) %d件 / 見つからない %d件", len(resolved), found_count, missing_count)
        return True

    success_count = 0
    fail_count = 0
    for item, path in resolved:
        contact_id = str(item.get("contactId", ""))
        source_file = item.get("sourceFile", "")

        if path is None:
            logger.info("skip | %s | %s | ファイルが見つかりません", contact_id, source_file)
            fail_count += 1
            continue

        thumb_b64 = build_list_thumb_b64(path)
        if not thumb_b64:
            logger.info("skip | %s | %s | サムネの生成に失敗しました", contact_id, source_file)
            fail_count += 1
            continue

        try:
            post_gas(
                cfg, "setThumb",
                {"id": contact_id, "thumbB64": thumb_b64, "sourceFile": source_file},
                non_retryable_errors=GAS_NON_RETRYABLE_ERRORS | {"not_found", "missing_params"},
            )
        except GasError as exc:
            logger.info("error | %s | %s | setThumb失敗: %s", contact_id, source_file, exc)
            fail_count += 1
            continue

        logger.info("ok | %s | %s", contact_id, source_file)
        success_count += 1

    logger.info("バックフィル完了(サムネ): 成功 %d件 / 失敗 %d件", success_count, fail_count)
    return fail_count == 0


def run_backfill(cfg: Config, dry_run: bool) -> bool:
    """画像バックフィルとサムネバックフィルをまとめて実行する。戻り値: 両方成功すればTrue。"""
    images_ok = run_backfill_images(cfg, dry_run)
    thumbs_ok = run_backfill_thumbs(cfg, dry_run)
    return images_ok and thumbs_ok


# --------------------------------------------------------------------------
# QRバックフィル(登録済み名刺のscan元ファイルからQR・SNSを読み、空欄だけ埋める)
# 標準出力/ログには件数・ID・成否のみを出し、URL等の内容は ingest/out/ の CSV にだけ書く
# --------------------------------------------------------------------------

OUT_DIR = SCRIPT_DIR / "out"
BACKUP_DIR = SCRIPT_DIR / "backup"
AI_CACHE_PATH = OUT_DIR / "qr_ai_cache.json"            # 旧形式(読み込みのみ。消さない)
QR_CACHE_PATH = OUT_DIR / "qr_ai_cache.jsonl"          # 現行: 1行1件 {sha256, result(AI), qr(payload一覧)}。追記・後勝ち
QR_BATCH_SIZE = 30

SNS_TOOL_NAME = "record_sns"
SNS_KEYS = ["line", "instagram", "x", "facebook", "url", "otherUrls", "email"]
SNS_SYSTEM_PROMPT = """\
あなたは名刺OCRの専門家です。与えられた名刺の画像またはPDFから、名刺に印刷された
SNSアカウント・URL・アイコン横のIDだけを抽出し、record_sns ツールを呼び出して返してください。説明文は不要です。

- line: LINEの友だち追加URL（LINE IDだけの場合は https://line.me/ti/p/~ID の形に）
- instagram: InstagramのアカウントURL（IDだけなら https://www.instagram.com/ID の形の完全なURLに）
- x: X（旧Twitter）のアカウントURL（IDだけなら https://x.com/ID の形の完全なURLに）
- facebook: FacebookのアカウントURL（IDだけなら https://www.facebook.com/ID の形の完全なURLに）
- url: ウェブサイト（HP）のURL
- otherUrls: 上記以外のSNS・URL（YouTube・TikTok等）を改行区切りで
- email: メールアドレス

ルール:
- 印刷されていないものを推測で作らないこと。読み取れない項目は空文字列にすること。
- 氏名・会社名など他の項目は不要。
"""
SNS_TOOL = {
    "name": SNS_TOOL_NAME,
    "description": "名刺に印刷されたSNS・URL・メールを記録する。読み取れない項目は空文字列にする。",
    "input_schema": {
        "type": "object",
        "properties": {k: {"type": "string"} for k in SNS_KEYS},
        "required": SNS_KEYS,
    },
}
SNS_USER_PROMPT = "この名刺（画像またはPDF）に印刷されたSNSアカウント・URL・メールだけを抽出してください。"


def _load_ai_cache() -> dict[str, dict[str, Any]]:
    """sha256 → {"result": AI結果 or None, "qr": payload一覧 or None}。旧 json を先に、jsonl を後に(後勝ち)読む。"""
    cache: dict[str, dict[str, Any]] = {}
    try:
        legacy = json.loads(AI_CACHE_PATH.read_text(encoding="utf-8"))
        if isinstance(legacy, dict):
            for sha, res in legacy.items():
                if isinstance(res, dict):
                    cache[str(sha)] = {"result": res, "qr": None}
    except (OSError, ValueError):
        pass
    try:
        with open(QR_CACHE_PATH, encoding="utf-8") as fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue  # 途中で切れた行などは無視
                if isinstance(rec, dict) and rec.get("sha256"):
                    cache[str(rec["sha256"])] = {"result": rec.get("result"), "qr": rec.get("qr")}
    except OSError:
        pass
    return cache


def _append_ai_cache(sha: str, entry: dict[str, Any]) -> None:
    """1件ずつ追記する(全件の書き直しをしない。件数が増えても1件の処理は一定)。"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with open(QR_CACHE_PATH, "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"sha256": sha, "result": entry.get("result"), "qr": entry.get("qr")}, ensure_ascii=False) + "\n")
        fh.flush()


def extract_sns_ai(client: anthropic.Anthropic, model: str, path: Path) -> dict[str, str]:
    """SNSだけをClaudeで読む。送信用のcontent block(base64)は呼び出し後すぐ破棄する。"""
    block = build_content_block(path)
    try:
        result = call_claude_with_retry(
            client, model, block,
            system=SNS_SYSTEM_PROMPT, tool=SNS_TOOL, user_prompt=SNS_USER_PROMPT,
        )
    finally:
        del block
    if not isinstance(result, dict):
        result = {}
    return {k: str(result.get(k) or "").strip() for k in SNS_KEYS}


def _found_from_sources(payloads: list[str], ai: dict[str, str]) -> dict[str, list[str]]:
    """QR payload の parse 結果を先、AI の値を後に連結した found {urls, emails, tels} を返す。"""
    found: dict[str, list[str]] = {"urls": [], "emails": [], "tels": []}
    for p in payloads:
        r = qr_links.parse_qr_payload(p)
        for k in found:
            found[k].extend(r[k])
    for k in ("line", "instagram", "x", "facebook", "url"):
        u = qr_links.normalize_url(ai.get(k, ""))
        if u:
            found["urls"].append(u)
    for line in str(ai.get("otherUrls", "")).splitlines():
        u = qr_links.normalize_url(line)
        if u:
            found["urls"].append(u)
    if ai.get("email", "").strip():
        found["emails"].append(ai["email"].strip())
    return found


def _count_found(found: dict[str, list[str]]) -> int:
    return sum(len(v) for v in found.values())


def _backfill_rows(contact_id: str, source_file: str, qr_count: int, ai_count: int, item: dict[str, Any]) -> list[list[str]]:
    status = str(item.get("status", ""))
    base = [contact_id, source_file, str(qr_count), str(ai_count), status]
    rows: list[list[str]] = []
    updates = item.get("updates") or {}
    before = item.get("before") or {}
    for slot, val in updates.items():
        if slot == "memo":
            continue
        rows.append(base + [slot, str(before.get(slot, "")), str(val), ""])
    cands = item.get("candidates") or []
    if cands:
        rows.append(base + ["memo", str(item.get("memoBefore", "")), str(item.get("memoAfter", "")), "\n".join(cands)])
    if not rows:
        rows.append(base + ["", "", "", ""])
    return rows


def run_qr_backfill(client: anthropic.Anthropic, cfg: Config, dry_run: bool, limit: Optional[int] = None) -> bool:
    """登録済み名刺の元ファイルからQR・SNSを読み、GASの fillContactLinks で空欄だけ埋める。戻り値: 失敗0件ならTrue。"""
    import csv

    logger = logging.getLogger("ingest")
    now = datetime.now()
    stamp = now.strftime("%Y%m%d%H%M")
    try:
        result = post_gas(cfg, "cardsForQrBackfill", {})
    except GasError as exc:
        logger.error("QRバックフィル対象の取得に失敗しました: %s", exc)
        return False
    items = result.get("data", {}).get("items", [])

    no_local = 0
    ai_fail = 0
    qr_cards = 0
    ai_cards = 0
    cache = _load_ai_cache()
    work: list[dict[str, Any]] = []  # {contactId, sourceFile, qr, ai, found}
    empty_ids: list[dict[str, Any]] = []
    targets: list[tuple[dict[str, Any], Path]] = []
    for item in items:
        path = _find_source_file(cfg.watch_dir, str(item.get("sourceFile", "")))
        if path is None:
            no_local += 1
        else:
            targets.append((item, path))
    if limit is not None and limit >= 0:
        targets = targets[:limit]  # ローカル画像のある対象のうち先頭N件だけ処理
    cached_hits = 0
    for item, path in targets:
        contact_id = str(item.get("contactId", ""))
        source_file = str(item.get("sourceFile", ""))
        sha = sha256_of_file(path)
        ent = cache.get(sha) or {}
        payloads = ent.get("qr")
        ai = ent.get("result")
        if payloads is not None and ai is not None:
            cached_hits += 1  # 再開: キャッシュ済みは画像を開かない・Claudeも呼ばない
        dirty = False
        if payloads is None:
            payloads = read_qr_payloads(path)
            dirty = True
        if ai is None:
            try:
                ai = extract_sns_ai(client, cfg.model, path)
                dirty = True
            except Exception as exc:  # AI失敗でもQR分は続ける(AI結果はキャッシュしない)
                ai_fail += 1
                logger.info("error | %s | SNS読取に失敗: %s", contact_id, type(exc).__name__)
                ai = None
        if dirty:
            cache[sha] = {"result": ai, "qr": payloads}
            _append_ai_cache(sha, cache[sha])
        ai = ai or {k: "" for k in SNS_KEYS}
        found = _found_from_sources(payloads, ai)
        qr_n = sum(_count_found(qr_links.parse_qr_payload(p)) for p in payloads)
        ai_n = _count_found(_found_from_sources([], ai))
        if payloads:
            qr_cards += 1
        if ai_n:
            ai_cards += 1
        rec = {"contactId": contact_id, "sourceFile": source_file, "qr": qr_n, "ai": ai_n, "found": found}
        (work if _count_found(found) else empty_ids).append(rec)
        gc.collect()
    logger.info("処理 %d件(うちキャッシュ済み %d件)", len(targets), cached_hits)

    out_rows: list[list[str]] = []
    for r in empty_ids:
        out_rows.append([r["contactId"], r["sourceFile"], str(r["qr"]), str(r["ai"]), "no_found", "", "", "", ""])

    unchanged = len(empty_ids)
    fill_cards = fill_cells = cand_cards = cand_lines = 0
    upd_cards = upd_cells = 0
    fail = ai_fail
    before_path = BACKUP_DIR / f"qr_backfill_before_{stamp}.csv"
    before_fh = None
    before_writer = None
    first_write = True
    try:
        for i in range(0, len(work), QR_BATCH_SIZE):
            batch = work[i:i + QR_BATCH_SIZE]
            payload_items = [{"id": r["contactId"], "found": r["found"]} for r in batch]
            try:
                pre = post_gas(cfg, "fillContactLinks", {"mode": "fill", "dryRun": True, "items": payload_items})
            except GasError as exc:
                logger.info("error | fillContactLinks(dryRun)失敗: %s", exc)
                fail += len(batch)
                continue
            pd = pre.get("data", {})
            c = pd.get("counts", {})
            fill_cards += int(c.get("fillCards", 0)); fill_cells += int(c.get("fillCells", 0))
            cand_cards += int(c.get("candidateCards", 0)); cand_lines += int(c.get("candidateLines", 0))
            unchanged += int(c.get("unchanged", 0))
            res_items = pd.get("items", [])
            if not dry_run:
                writes = [it for it in res_items if it.get("status") in ("fill", "candidate")]
                if writes:
                    if before_fh is None:
                        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
                        before_fh = open(before_path, "a", encoding="utf-8-sig", newline="")
                        before_writer = csv.writer(before_fh)
                        before_writer.writerow(["contactId", "slot", "before", "after"])
                    for it in writes:
                        for slot, val in (it.get("updates") or {}).items():
                            before_writer.writerow([it.get("id", ""), slot, (it.get("before") or {}).get(slot, ""), val])
                    before_fh.flush()
                    try:
                        real = post_gas(cfg, "fillContactLinks", {
                            "mode": "fill", "dryRun": False, "backup": first_write,
                            "items": [x for x in payload_items if x["id"] in {w.get("id") for w in writes}],
                        })
                    except GasError as exc:
                        logger.info("error | fillContactLinks(本書込)失敗: %s", exc)
                        fail += len(writes)
                        continue
                    if first_write:
                        first_write = False
                        names = real.get("data", {}).get("backups") or []
                        if names:
                            logger.info("GASがバックアップシートを作成しました: %s", ", ".join(map(str, names)))
                    rc = real.get("data", {}).get("counts", {})
                    upd_cards += int(rc.get("fillCards", 0)); upd_cells += int(rc.get("fillCells", 0))
                    res_items = real.get("data", {}).get("items", res_items)
            by_id = {str(it.get("id", "")): it for it in res_items}
            for r in batch:
                it = by_id.get(r["contactId"], {"status": "unknown"})
                for row in _backfill_rows(r["contactId"], r["sourceFile"], r["qr"], r["ai"], it):
                    out_rows.append(row)
    finally:
        if before_fh is not None:
            before_fh.close()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"qr_backfill_{'dryrun' if dry_run else 'run'}_{stamp}.csv"
    with open(out_path, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["contactId", "sourceFile", "qrCount", "aiCount", "status", "slot", "before", "after", "candidate"])
        w.writerows(out_rows)

    logger.info(
        "QRバックフィル%s: 対象 %d / ローカル画像なし %d / QR検出 %d / AI検出 %d / 埋める予定 %d枚・%dセル / 候補追記 %d枚・%d行 / 変化なし %d / 失敗 %d",
        "(dry-run)" if dry_run else "", len(items), no_local, qr_cards, ai_cards,
        fill_cards, fill_cells, cand_cards, cand_lines, unchanged, fail,
    )
    if not dry_run:
        logger.info("QRバックフィル更新: %d枚・%dセル", upd_cards, upd_cells)
    logger.info("結果CSV: %s", out_path)
    return fail == 0


def run_qr_restore(cfg: Config, csv_path: Path, dry_run: bool) -> bool:
    """--qr-backfill 本実行が残した before CSV(contactId, slot, before, after)から元の値に戻す。"""
    import csv

    logger = logging.getLogger("ingest")
    try:
        with open(csv_path, encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.DictReader(fh))
    except OSError as exc:
        logger.error("before CSVを読めません: %s", exc)
        return False
    grouped: dict[str, dict[str, dict[str, str]]] = {}
    for r in rows:
        cid = str(r.get("contactId", "")).strip()
        slot = str(r.get("slot", "")).strip()
        if not cid or not slot:
            continue
        g = grouped.setdefault(cid, {"before": {}, "after": {}})
        g["before"][slot] = r.get("before", "") or ""
        g["after"][slot] = r.get("after", "") or ""
    items = [{"id": cid, "before": g["before"], "after": g["after"]} for cid, g in grouped.items()]

    restored = skipped = not_found = 0
    fail = 0
    for i in range(0, len(items), QR_BATCH_SIZE):
        batch = items[i:i + QR_BATCH_SIZE]
        try:
            res = post_gas(cfg, "fillContactLinks", {"mode": "restore", "dryRun": dry_run, "items": batch})
        except GasError as exc:
            logger.info("error | restore失敗: %s", exc)
            fail += len(batch)
            continue
        c = res.get("data", {}).get("counts", {})
        restored += int(c.get("restoredCells", 0)); skipped += int(c.get("skippedCells", 0)); not_found += int(c.get("notFound", 0))
    logger.info("QR復元%s: 対象 %d枚 / 復元 %dセル / スキップ(その後に変更あり) %dセル / 見つからない %d / 失敗 %d",
                "(dry-run)" if dry_run else "", len(items), restored, skipped, not_found, fail)
    return fail == 0


# --------------------------------------------------------------------------
# エントリーポイント
# --------------------------------------------------------------------------

def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="ScanSnapで取り込んだ名刺画像をClaudeで読み取り、GASのスプレッドシートに登録します。",
    )
    parser.add_argument("--once", action="store_true", help="監視フォルダを1回だけ走査する(既定動作)")
    parser.add_argument("--watch", action="store_true", help="60秒間隔で無限ループする(Ctrl+Cで終了)")
    parser.add_argument("--dry-run", action="store_true", help="GASに送信せず、抽出結果のJSONを標準出力に表示する")
    parser.add_argument("--file", type=str, default=None, help="監視フォルダ外のファイルも含め、指定した1ファイルのみ処理する")
    parser.add_argument(
        "--backfill", action="store_true",
        help="画像が未登録の名刺に、scan元ファイル(done/error配下)から表裏画像を紐付ける(GASのattachImages)",
    )
    parser.add_argument(
        "--qr-backfill", action="store_true",
        help="登録済み名刺のscan元ファイルからQR・SNSを読み、空欄だけ埋める(GASのfillContactLinks)。--dry-runで確認のみ",
    )
    parser.add_argument(
        "--limit", type=int, default=None, metavar="N",
        help="--qr-backfill で、ローカル画像のある対象のうち先頭N件だけ処理する(キャッシュ済みは画像を開かない)",
    )
    parser.add_argument(
        "--restore", type=str, default=None, metavar="CSV",
        help="--qr-backfill 本実行が ingest/backup に残した before CSV から元の値に戻す(--dry-runで確認のみ)",
    )
    return parser.parse_args(argv)


def check_config(cfg: Config, require_gas: bool, require_anthropic: bool = True) -> Optional[str]:
    """必須設定が揃っているかを確認し、不足があればエラーメッセージを返す。"""
    if require_anthropic and not os.environ.get("ANTHROPIC_API_KEY"):
        return "ANTHROPIC_API_KEYが設定されていません(.envを確認してください)"
    if require_gas:
        if not cfg.gas_url:
            return "GAS_URLが設定されていません(.envを確認してください)"
        if not cfg.ingest_key and not (cfg.app_user and cfg.app_pass):
            return "INGEST_KEY(またはAPP_USER/APP_PASS)が設定されていません(.envを確認してください)"
    return None


def main(argv: Optional[list[str]] = None) -> int:
    # Windowsコンソールの文字化け対策
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass

    args = parse_args(argv)
    cfg = load_config()
    logger = setup_logging()

    # --backfill はdry-run時もcardsWithoutImage取得でGASに接続するため、常にGAS設定が必要
    require_gas = args.backfill or args.qr_backfill or bool(args.restore) or not args.dry_run
    err = check_config(cfg, require_gas=require_gas, require_anthropic=not args.restore)
    if err:
        logger.error(err)
        return 1

    if args.restore:
        if not args.dry_run and not acquire_lock():
            return 0
        try:
            return 0 if run_qr_restore(cfg, Path(args.restore), dry_run=args.dry_run) else 1
        finally:
            if not args.dry_run:
                release_lock()

    if args.qr_backfill:
        client = anthropic.Anthropic(max_retries=2)
        if not args.dry_run and not acquire_lock():
            return 0
        try:
            return 0 if run_qr_backfill(client, cfg, dry_run=args.dry_run, limit=args.limit) else 1
        finally:
            if not args.dry_run:
                release_lock()

    if args.backfill:
        if args.dry_run:
            return 0 if run_backfill(cfg, dry_run=True) else 1
        if not acquire_lock():
            return 0
        try:
            return 0 if run_backfill(cfg, dry_run=False) else 1
        finally:
            release_lock()

    client = anthropic.Anthropic(max_retries=2)

    # 書き込みを伴う実行は多重起動を防ぐ(dry-runは何も書かないのでロック不要)
    locked = False
    if not args.dry_run:
        if not acquire_lock():
            return 0
        locked = True
    try:
        if args.file:
            ok = run_single_file(client, cfg, Path(args.file), dry_run=args.dry_run)
            return 0 if ok else 1

        if args.watch:
            run_watch(client, cfg)
            return 0

        # --dry-run 単独 または --once(既定) または何も指定なし
        all_ok = run_scan_once(client, cfg, dry_run=args.dry_run)
        if args.dry_run:
            return 0 if all_ok else 1
        return 0
    finally:
        if locked:
            release_lock()


if __name__ == "__main__":
    sys.exit(main())
