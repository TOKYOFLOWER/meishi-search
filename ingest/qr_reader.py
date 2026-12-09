"""名刺画像からQRコードを読み取る(OpenCV)。

読み取った文字列(payload)の中身はログに出さない(件数のみ)。
"""
from __future__ import annotations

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


def _decode_one(img: Image.Image) -> List[str]:
    """1画像から読む。取れなければ 白黒反転 → 2倍拡大 → 大津の二値化 の順に再試行する。"""
    gray = cv2.cvtColor(np.array(img.convert("RGB")), cv2.COLOR_RGB2GRAY)
    attempts: list[Callable[[], "np.ndarray"]] = [
        lambda: gray,
        lambda: cv2.bitwise_not(gray),
        lambda: cv2.resize(gray, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC),
        lambda: cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1],
    ]
    for make in attempts:
        try:
            found = _decode_gray(make())
        except Exception:  # OpenCV の内部エラーは取れなかった扱い
            found = []
        if found:
            return found
    return []


def decode_qr_images(images: Iterable[Image.Image]) -> List[str]:
    """画像群のQRを全て読み、空文字・重複を除いて読んだ順に返す。例外は握りつぶして空扱い。"""
    out: List[str] = []
    seen = set()
    for img in images:
        try:
            found = _decode_one(img)
        except Exception:
            found = []
        for s in found:
            if s not in seen:
                seen.add(s)
                out.append(s)
    logging.getLogger("ingest").debug("QR読取: %d件", len(out))
    return out


def decode_qr_file(path: Path, load_images: Callable[[Path], List[Image.Image]]) -> List[str]:
    """名刺ファイルのQRを読む。load_images は ingest._load_card_page_images 相当(表裏のページ画像を返す)。"""
    try:
        images = load_images(path)
    except Exception:
        return []
    return decode_qr_images(images)
