"""qr_reader の検証。qrcode で合成QR画像を一時生成する(画像はコミットしない)。"""
import sys
from pathlib import Path

import pytest
import qrcode
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import qr_reader  # noqa: E402

LINE_URL = "https://line.me/ti/p/~example"
VCARD = ("BEGIN:VCARD\nVERSION:3.0\nFN:Test Taro\nTEL;TYPE=CELL:090-0000-0000\n"
         "EMAIL:taro@example.com\nURL:https://www.example.com/\nEND:VCARD")


def make_qr(data: str, box: int = 8, border: int = 4) -> Image.Image:
    qr = qrcode.QRCode(box_size=box, border=border)
    qr.add_data(data)
    qr.make(fit=True)
    return qr.make_image(fill_color="black", back_color="white").convert("RGB")


def on_card(qr_img: Image.Image, size=(900, 600), pos=(550, 250)) -> Image.Image:
    card = Image.new("RGB", size, "white")
    card.paste(qr_img, pos)
    return card


def test_plain_url():
    assert qr_reader.decode_qr_images([make_qr("https://example.com/a")]) == ["https://example.com/a"]


def test_line_url_on_card():
    assert qr_reader.decode_qr_images([on_card(make_qr(LINE_URL))]) == [LINE_URL]


def test_inverted_colors():
    inv = ImageOps.invert(make_qr("https://example.com/inv"))
    assert qr_reader.decode_qr_images([inv]) == ["https://example.com/inv"]


def test_vcard():
    assert qr_reader.decode_qr_images([make_qr(VCARD, box=6)]) == [VCARD]


def test_small_image_needs_upscale():
    small = make_qr("https://example.com/s", box=2, border=2)
    out = qr_reader.decode_qr_images([small])
    assert out == ["https://example.com/s"]


def test_front_and_back_with_different_qr_and_dedupe():
    front = on_card(make_qr("https://example.com/front"))
    back = on_card(make_qr("https://example.com/back"))
    out = qr_reader.decode_qr_images([front, back, front])
    assert out == ["https://example.com/front", "https://example.com/back"]


def test_no_qr_and_errors_are_empty():
    assert qr_reader.decode_qr_images([Image.new("RGB", (200, 200), "white")]) == []
    assert qr_reader.decode_qr_images([object()]) == []  # 例外は握りつぶす
    assert qr_reader.decode_qr_images([]) == []


def test_decode_qr_file_uses_loader(tmp_path):
    p = tmp_path / "card.png"
    on_card(make_qr(LINE_URL)).save(p)
    loader = lambda path: [Image.open(path).convert("RGB")]  # noqa: E731
    assert qr_reader.decode_qr_file(p, loader) == [LINE_URL]
    assert qr_reader.decode_qr_file(p, lambda path: (_ for _ in ()).throw(OSError("x"))) == []


def test_large_image_is_downscaled_and_generators_are_accepted():
    big = on_card(make_qr("https://example.com/big", box=14), size=(5000, 3500), pos=(3200, 1500))

    def gen():
        yield big
        yield make_qr("https://example.com/second")

    assert qr_reader.decode_qr_images(gen()) == ["https://example.com/big", "https://example.com/second"]
