"""名刺画像からQRコードを読み取る(OpenCV)。

読み取った文字列(payload)の中身はログに出さない(件数のみ)。
"""
from __future__ import annotations

import gc
import logging
from pathlib import Path
from typing import Any, Callable, Iterable, List

import cv2
import numpy as np
from PIL import Image


def _decode_gray(gray: "np.ndarray") -> List[str]:
    det = cv2.QRCodeDetector()
    ok, infos, _pts, _ = det.detectAndDecodeMulti(gray)
    if not ok or infos is None:
        return []
    return [s for s in infos if s]


QR_MAX_EDGE = 2000       # 読取前に長辺をこのサイズまで縮小(メモリ・速度対策)
QR_UPSCALE_MAX_EDGE = 3000  # 最終手段の2倍拡大でも長辺はこのサイズまで


def _decode_one(img: Image.Image) -> List[str]:
    """1画像から読む。長辺2000pxに縮小し 通常 → 白黒反転 → 大津の二値化 を試し、全部失敗した時だけ2倍拡大(長辺3000pxまで)を試す。"""
    gray = cv2.cvtColor(np.array(img.convert("RGB")), cv2.COLOR_RGB2GRAY)
    long_edge = max(gray.shape[:2])
    if long_edge > QR_MAX_EDGE:
        k = QR_MAX_EDGE / long_edge
        gray = cv2.resize(gray, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    attempts: list[Callable[[], "np.ndarray"]] = [
        lambda: gray,
        lambda: cv2.bitwise_not(gray),
        lambda: cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1],
    ]
    for make in attempts:
        try:
            found = _decode_gray(make())
        except Exception:  # OpenCV の内部エラーは取れなかった扱い
            found = []
        if found:
            return found
    scale = min(2.0, QR_UPSCALE_MAX_EDGE / max(gray.shape[:2]))
    if scale > 1.0:
        try:
            big = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
            return _decode_gray(big)
        except Exception:
            return []
    return []


def decode_qr_images(images: Iterable[Image.Image]) -> List[str]:
    """画像群のQRを全て読み、空文字・重複を除いて読んだ順に返す。例外は握りつぶして空扱い。

    images はジェネレータでもよい。1枚読むごとに参照を捨てて gc する(全ページを同時に保持しない)。
    """
    out: List[str] = []
    seen = set()
    try:
        for img in images:
            try:
                found = _decode_one(img)
            except Exception:
                found = []
            del img
            for s in found:
                if s not in seen:
                    seen.add(s)
                    out.append(s)
            gc.collect()
    except Exception:  # ページ読込(PDF等)の失敗はそこまでの結果を返す
        pass
    logging.getLogger("ingest").debug("QR読取: %d件", len(out))
    return out


def decode_qr_file(path: Path, load_images: Callable[[Path], List[Image.Image]]) -> List[str]:
    """名刺ファイルのQRを読む。load_images は ingest._load_card_page_images 相当(表裏のページ画像を返す)。"""
    try:
        images = load_images(path)  # リストでもジェネレータでもよい
    except Exception:
        return []
    return decode_qr_images(images)
