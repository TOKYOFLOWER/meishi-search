"""--qr-backfill / --restore / 新規取込のQRマージの検証（post_gas・Claude はモック。合成データのみ）。"""
import contextlib
import csv
import importlib.util
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
import qrcode
from PIL import Image

HERE = Path(__file__).resolve().parent
SCRIPT_DIR = HERE.parent
sys.path.insert(0, str(SCRIPT_DIR))
spec = importlib.util.spec_from_file_location("meishi_ingest_qr_backfill", SCRIPT_DIR / "ingest.py")
ingest = importlib.util.module_from_spec(spec)
sys.modules["meishi_ingest_qr_backfill"] = ingest
spec.loader.exec_module(ingest)

LINE_URL = "https://line.me/ti/p/~example"
IG_URL = "https://www.instagram.com/example_user"


def make_card_png(path: Path, qr_text=None):
    img = Image.new("RGB", (900, 600), "white")
    if qr_text:
        qr = qrcode.QRCode(box_size=8, border=4)
        qr.add_data(qr_text)
        qr.make(fit=True)
        img.paste(qr.make_image(fill_color="black", back_color="white").convert("RGB"), (550, 250))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def tool_resp(name, data):
    blk = SimpleNamespace(type="tool_use", name=name, input=data)
    return SimpleNamespace(stop_reason="tool_use", content=[blk])


class FakeClient:
    def __init__(self, sns_by_call=None, card=None):
        self.calls = 0
        self.sns = sns_by_call or {}
        self.card = card
        self.messages = SimpleNamespace(create=self._create)

    def _create(self, **kw):
        self.calls += 1
        name = kw["tools"][0]["name"]
        if name == "record_sns":
            return tool_resp(name, dict(self.sns))
        return tool_resp(name, dict(self.card))


@pytest.fixture
def env(tmp_path, monkeypatch):
    watch = tmp_path / "watch"
    make_card_png(watch / "done" / "202609" / "c1.png", LINE_URL)
    make_card_png(watch / "done" / "202609" / "c2.png", None)
    monkeypatch.setattr(ingest, "OUT_DIR", tmp_path / "out")
    monkeypatch.setattr(ingest, "BACKUP_DIR", tmp_path / "backup")
    monkeypatch.setattr(ingest, "AI_CACHE_PATH", tmp_path / "out" / "qr_ai_cache.json")
    monkeypatch.setattr(ingest, "QR_CACHE_PATH", tmp_path / "out" / "qr_ai_cache.jsonl")
    monkeypatch.setattr(ingest, "QR_BATCH_SIZE", 1)
    cfg = ingest.Config(gas_url="https://example.com/exec", app_user="", app_pass="", watch_dir=watch, model="dummy", ingest_key="k")
    items = [
        {"contactId": "M1", "sourceFile": "c1.png"},
        {"contactId": "M2", "sourceFile": "c2.png"},
        {"contactId": "M3", "sourceFile": "mobile-D123"},  # スマホ登録: ローカルに元ファイルなし
        {"contactId": "M4", "sourceFile": ""},
    ]
    calls = []

    def fake_post(cfg_, action, payload, non_retryable_errors=None):
        calls.append((action, json.loads(json.dumps(payload))))
        if action == "cardsForQrBackfill":
            return {"ok": True, "data": {"items": items}}
        if action == "fillContactLinks":
            if payload["mode"] == "restore":
                n = len(payload["items"])
                return {"ok": True, "data": {"counts": {"restoredCells": n, "skippedCells": 0, "notFound": 0}, "items": []}}
            res = []
            for it in payload["items"]:
                urls = it["found"]["urls"]
                res.append({"id": it["id"], "status": "fill", "updates": {"line": urls[0]}, "before": {"line": ""}, "candidates": [], "memoBefore": "", "memoAfter": ""})
            return {"ok": True, "data": {"mode": "fill", "dryRun": payload["dryRun"], "backups": [] if payload["dryRun"] else ["名刺DB_bak_202601010000"],
                    "counts": {"fillCards": len(res), "fillCells": len(res), "candidateCards": 0, "candidateLines": 0, "unchanged": 0}, "items": res}}
        raise AssertionError(action)

    monkeypatch.setattr(ingest, "post_gas", fake_post)
    return SimpleNamespace(cfg=cfg, calls=calls, tmp=tmp_path, items=items)


def run_capturing(fn, *a, **kw):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        ing = __import__("logging").getLogger("ingest")
        buf = io.StringIO()
        h = __import__("logging").StreamHandler(buf)
        ing.addHandler(h)
        old = ing.level
        ing.setLevel(10)
        try:
            r = fn(*a, **kw)
        finally:
            ing.removeHandler(h)
            ing.setLevel(old)
    return r, out.getvalue() + buf.getvalue()


def fills(calls):
    return [(p["dryRun"], p.get("backup")) for a, p in calls if a == "fillContactLinks"]


def test_dry_run_never_writes_and_reports_counts_only(env):
    client = FakeClient({"instagram": IG_URL})
    ok, text = run_capturing(ingest.run_qr_backfill, client, env.cfg, True)
    assert ok
    assert all(d is True for d, _ in fills(env.calls))  # dryRun:true のみ
    assert not (env.tmp / "backup").exists()
    assert "ローカル画像なし 2" in text and "対象 4" in text and "QR検出 1" in text and "AI検出 2" in text
    assert "埋める予定 2枚・2セル" in text
    for secret in ("line.me", "instagram.com", "example_user"):
        assert secret not in text
    csvs = list((env.tmp / "out").glob("qr_backfill_dryrun_*.csv"))
    assert len(csvs) == 1
    rows = list(csv.reader(open(csvs[0], encoding="utf-8-sig", newline="")))
    assert rows[0] == ["contactId", "sourceFile", "qrCount", "aiCount", "status", "slot", "before", "after", "candidate"]
    assert {r[0] for r in rows[1:]} == {"M1", "M2"}


def test_real_run_order_before_csv_and_backup_flag(env):
    client = FakeClient({"instagram": IG_URL})
    ok, text = run_capturing(ingest.run_qr_backfill, client, env.cfg, False)
    assert ok
    # バッチごとに dryRun:true → dryRun:false。backup:true は最初の本書込だけ
    assert fills(env.calls) == [(True, None), (False, True), (True, None), (False, False)]
    before = list((env.tmp / "backup").glob("qr_backfill_before_*.csv"))
    assert len(before) == 1
    rows = list(csv.reader(open(before[0], encoding="utf-8-sig", newline="")))
    assert rows[0] == ["contactId", "slot", "before", "after"]
    assert {(r[0], r[1]) for r in rows[1:]} == {("M1", "line"), ("M2", "line")}
    assert "更新: 2枚・2セル" in text and "名刺DB_bak_202601010000" in text
    assert "line.me" not in text and "instagram.com" not in text
    assert list((env.tmp / "out").glob("qr_backfill_run_*.csv"))


def test_ai_result_is_cached_between_runs(env):
    client = FakeClient({"instagram": IG_URL})
    run_capturing(ingest.run_qr_backfill, client, env.cfg, True)
    assert client.calls == 2  # c1, c2
    run_capturing(ingest.run_qr_backfill, client, env.cfg, False)
    assert client.calls == 2  # dry-run → 本実行で再呼出しなし
    lines = [json.loads(l) for l in (env.tmp / "out" / "qr_ai_cache.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(lines) == 2 and all(len(r["sha256"]) == 64 and "result" in r and "qr" in r for r in lines)


def test_nothing_found_is_skipped_not_sent(env):
    client = FakeClient({})  # c2 は QR もAIも空
    env.items[:] = [env.items[1]]
    ok, text = run_capturing(ingest.run_qr_backfill, client, env.cfg, False)
    assert ok and fills(env.calls) == []
    assert "変化なし 1" in text


def test_restore_batches_and_no_values_in_output(env):
    p = env.tmp / "before.csv"
    with open(p, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["contactId", "slot", "before", "after"])
        w.writerow(["M1", "line", "", LINE_URL])
        w.writerow(["M1", "memo", "m", "m\n[QR候補] X: " + IG_URL])
        w.writerow(["M2", "hp", "", "https://example.com/"])
    ok, text = run_capturing(ingest.run_qr_restore, env.cfg, p, False)
    assert ok
    sent = [pl for a, pl in env.calls if a == "fillContactLinks"]
    assert len(sent) == 2 and all(s["mode"] == "restore" and s["dryRun"] is False for s in sent)  # 30件ずつ(ここでは1件ずつ)
    m1 = sent[0]["items"][0]
    assert m1["id"] == "M1" and m1["before"] == {"line": "", "memo": "m"} and m1["after"]["line"] == LINE_URL
    assert "復元 2セル" in text and "line.me" not in text and "example.com" not in text
    ok, _ = run_capturing(ingest.run_qr_restore, env.cfg, p, True)
    assert [pl["dryRun"] for a, pl in env.calls if a == "fillContactLinks"][-2:] == [True, True]


def test_new_ingest_merges_qr_with_priority(env, monkeypatch):
    path = env.cfg.watch_dir / "new1.png"
    make_card_png(path, "mailto:qr@example.com")
    card = {k: "" for k in ingest.CARD_KEYS}
    card.update({"name": "山田 花子", "company": "テスト商事", "email": "ai@example.com", "url": "https://ai.example.com"})
    client = FakeClient(card=card)
    sent = {}
    monkeypatch.setattr(ingest, "send_to_gas", lambda cfg, c: (sent.update(c), {"ok": True, "row": 5})[1])
    state = {"files": {}}
    res = ingest.process_file(client, env.cfg, state, path, dry_run=False, skip_write_check=True)
    assert res == "ok"
    assert sent["email"] == "qr@example.com" and sent["url"] == "https://ai.example.com"
    assert "[AI候補] メール: ai@example.com" in sent["memo"]


def test_new_ingest_without_qr_is_unchanged_and_tool_has_new_keys(env, monkeypatch):
    path = env.cfg.watch_dir / "new2.png"
    make_card_png(path, None)
    card = {k: "" for k in ingest.CARD_KEYS}
    card.update({"name": "山田 花子", "email": "ai@example.com", "instagram": IG_URL})
    sent = {}
    monkeypatch.setattr(ingest, "send_to_gas", lambda cfg, c: (sent.update(c), {"ok": True, "row": 6})[1])
    ingest.process_file(FakeClient(card=card), env.cfg, {"files": {}}, path, dry_run=False, skip_write_check=True)
    assert sent["email"] == "ai@example.com" and sent["instagram"] == IG_URL and sent["memo"] == ""
    props = ingest.CARD_TOOL["input_schema"]["properties"]
    assert all(k in props for k in ("line", "instagram", "x", "facebook", "otherUrls"))
    assert "otherUrls" in ingest.SYSTEM_PROMPT and "印刷されたSNS" in ingest.SYSTEM_PROMPT


def test_limit_processes_only_first_n_with_local_file(env):
    client = FakeClient({"instagram": IG_URL})
    ok, text = run_capturing(ingest.run_qr_backfill, client, env.cfg, True, limit=1)
    assert ok and client.calls == 1
    sent = [pl for a, pl in env.calls if a == "fillContactLinks"]
    assert len(sent) == 1 and [i["id"] for i in sent[0]["items"]] == ["M1"]
    assert "処理 1件" in text


def test_resume_uses_cache_without_opening_images_or_claude(env, monkeypatch):
    client = FakeClient({"instagram": IG_URL})
    run_capturing(ingest.run_qr_backfill, client, env.cfg, True)
    assert client.calls == 2

    def boom(*a, **k):
        raise AssertionError("キャッシュ済みなのに画像を開いた/Claudeを呼んだ")

    monkeypatch.setattr(ingest, "_iter_card_page_images", boom)
    monkeypatch.setattr(ingest, "_load_card_page_images", boom)
    ok, text = run_capturing(ingest.run_qr_backfill, client, env.cfg, False)
    assert ok and client.calls == 2
    assert "キャッシュ済み 2件" in text
    assert [d for d, _ in fills(env.calls) if d is False]  # 本実行の書込みは行われる


def test_legacy_json_cache_is_inherited_and_kept(env):
    sha = ingest.sha256_of_file(env.cfg.watch_dir / "done" / "202609" / "c1.png")
    legacy = {k: "" for k in ingest.SNS_KEYS}
    ingest.AI_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    ingest.AI_CACHE_PATH.write_text(json.dumps({sha: legacy}), encoding="utf-8")
    client = FakeClient({"instagram": IG_URL})
    ok, _ = run_capturing(ingest.run_qr_backfill, client, env.cfg, True)
    assert ok and client.calls == 1  # c1 は旧キャッシュ済み(Claude不要)、c2 だけ呼ぶ
    assert ingest.AI_CACHE_PATH.exists()  # 旧ファイルは消さない
    recs = {json.loads(l)["sha256"]: json.loads(l) for l in ingest.QR_CACHE_PATH.read_text(encoding="utf-8").splitlines()}
    assert recs[sha]["qr"] == [LINE_URL]  # QR結果を追記して以後は画像を開かない
