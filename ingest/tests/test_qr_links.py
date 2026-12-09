"""qr_links.py の検証。tests/qr_links_cases.json（JS 側と共通の合成ケース）を読んで検証する。"""
import copy
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ingest"))
import qr_links  # noqa: E402

CASES = json.loads((ROOT / "tests" / "qr_links_cases.json").read_text(encoding="utf-8"))
FN = {
    "normalizeUrl": qr_links.normalize_url,
    "classifyUrl": qr_links.classify_url,
    "parseQrPayload": qr_links.parse_qr_payload,
    "mergeContactLinks": qr_links.merge_contact_links,
    "mergeQrIntoCard": qr_links.merge_qr_into_card,
}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_case(case):
    args = copy.deepcopy(case["args"])
    got = FN[case["fn"]](*args)
    assert got == case["expected"]
    if case["fn"] == "mergeQrIntoCard":
        assert args[0] == case["args"][0]  # 引数を変更しない
