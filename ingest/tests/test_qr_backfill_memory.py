"""run_qr_backfill のピークメモリ(RSS)を合成データ50件(画像25＋PDF25)で測る。post_gas と Claude はモック。"""
import importlib.util
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import psutil
import qrcode
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SCRIPT_DIR))
spec = importlib.util.spec_from_file_location("meishi_ingest_qr_mem", SCRIPT_DIR / "ingest.py")
ingest = importlib.util.module_from_spec(spec)
sys.modules["meishi_ingest_qr_mem"] = ingest
spec.loader.exec_module(ingest)

PEAK_LIMIT_MB = 500


def make_card(path: Path, text: str, big: bool):
    size = (3000, 2000) if big else (900, 600)
    img = Image.new("RGB", size, "white")
    qr = qrcode.QRCode(box_size=10 if big else 8, border=4)
    qr.add_data(text)
    qr.make(fit=True)
    img.paste(qr.make_image(fill_color="black", back_color="white").convert("RGB"), (size[0] - 700, size[1] // 3))
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix == ".pdf":
        img.save(path, "PDF", resolution=150.0)
    else:
        img.save(path)


def test_peak_rss_under_limit(tmp_path, monkeypatch):
    watch = tmp_path / "watch"
    items = []
    for i in range(50):
        name = f"card{i:02d}." + ("pdf" if i % 2 else "png")
        make_card(watch / "done" / "202609" / name, f"https://example.com/m{i}", big=(i % 5 == 0))
        items.append({"contactId": f"M{i:05d}", "sourceFile": name})
    monkeypatch.setattr(ingest, "OUT_DIR", tmp_path / "out")
    monkeypatch.setattr(ingest, "BACKUP_DIR", tmp_path / "backup")
    monkeypatch.setattr(ingest, "AI_CACHE_PATH", tmp_path / "out" / "qr_ai_cache.json")
    monkeypatch.setattr(ingest, "QR_CACHE_PATH", tmp_path / "out" / "qr_ai_cache.jsonl")

    def fake_post(cfg, action, payload, non_retryable_errors=None):
        if action == "cardsForQrBackfill":
            return {"ok": True, "data": {"items": items}}
        res = [{"id": it["id"], "status": "fill", "updates": {"hp": it["found"]["urls"][0]}, "before": {"hp": ""}, "candidates": [], "memoBefore": "", "memoAfter": ""} for it in payload["items"]]
        return {"ok": True, "data": {"counts": {"fillCards": len(res), "fillCells": len(res), "candidateCards": 0, "candidateLines": 0, "unchanged": 0}, "items": res, "backups": []}}

    monkeypatch.setattr(ingest, "post_gas", fake_post)
    blk = SimpleNamespace(type="tool_use", name="record_sns", input={k: "" for k in ingest.SNS_KEYS})
    client = SimpleNamespace(messages=SimpleNamespace(create=lambda **kw: SimpleNamespace(stop_reason="tool_use", content=[blk])))
    cfg = ingest.Config(gas_url="https://example.com/exec", app_user="", app_pass="", watch_dir=watch, model="dummy", ingest_key="k")

    proc = psutil.Process()
    peak = {"rss": proc.memory_info().rss}
    stop = threading.Event()

    def sample():
        while not stop.is_set():
            peak["rss"] = max(peak["rss"], proc.memory_info().rss)
            time.sleep(0.02)

    th = threading.Thread(target=sample, daemon=True)
    th.start()
    try:
        assert ingest.run_qr_backfill(client, cfg, dry_run=False)
    finally:
        stop.set()
        th.join()
    mb = peak["rss"] / 1024 / 1024
    print(f"peak RSS: {mb:.0f} MB")
    assert mb <= PEAK_LIMIT_MB
