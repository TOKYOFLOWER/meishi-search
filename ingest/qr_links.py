"""QR・URL の振り分けロジック（lf-core.js の LF.qr / src/Code.js の qr*_ と同一仕様）。

共通ケースは tests/qr_links_cases.json で検証する。関数は副作用なし（引数を変更しない）。
"""
import re
from typing import Any, Dict, List
from urllib.parse import unquote

QR_DOMAINS = [
    ("line", ["line.me", "lin.ee"]),
    ("instagram", ["instagram.com"]),
    ("x", ["x.com", "twitter.com"]),
    ("facebook", ["facebook.com", "fb.com", "fb.me"]),
    ("youtube", ["youtube.com", "youtu.be"]),
    ("linkedin", ["linkedin.com"]),
    ("other", ["tiktok.com", "threads.net", "threads.com",
               "pinterest.com", "note.com", "ameblo.jp", "lit.link", "linktr.ee"]),
]
SLOT_LABEL = {"line": "LINE", "instagram": "Instagram", "x": "X", "facebook": "Facebook", "youtube": "YouTube", "linkedin": "LinkedIn", "hp": "HP",
              "other": "その他URL", "email": "メール", "tel": "電話", "mobile": "電話"}
SLOT_ORDER = ["line", "instagram", "x", "facebook", "youtube", "linkedin", "hp", "other", "email", "tel", "mobile"]
CARD_KEY = {"line": "line", "instagram": "instagram", "x": "x", "facebook": "facebook", "youtube": "otherUrls", "linkedin": "otherUrls", "hp": "url",
            "other": "otherUrls", "email": "email", "tel": "tel", "mobile": "mobile"}

_RE_SCHEME = re.compile(r"^https?://[^\s/?#]", re.I)
_RE_BARE = re.compile(r"^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(/\S*)?$", re.I)


def _s(v: Any) -> str:
    return "" if v is None else str(v)


def normalize_url(s: Any) -> str:
    s = _s(s).strip()
    if _RE_SCHEME.match(s):
        return s
    if _RE_BARE.match(s):
        return "https://" + s
    return ""


def _host(url: str) -> str:
    h = re.sub(r"^https?://", "", url, flags=re.I)
    h = re.split(r"[/?#]", h)[0]
    h = re.sub(r"^.*@", "", h)
    h = re.sub(r":\d*$", "", h).lower()
    return re.sub(r"^www\.", "", h)


def classify_url(url: Any) -> str:
    u = normalize_url(url)
    if not u:
        return ""
    host = _host(u)
    for kind, domains in QR_DOMAINS:
        for d in domains:
            if host == d or host.endswith("." + d):
                return kind
    return "web"


def _unescape(v: str) -> str:
    return re.sub(r"\\(.)", r"\1", v, flags=re.S)


def _split_unescaped(s: str, sep: str) -> List[str]:
    out, cur, i = [], "", 0
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s):
            cur += c + s[i + 1]
            i += 2
            continue
        if c == sep:
            out.append(cur)
            cur = ""
        else:
            cur += c
        i += 1
    out.append(cur)
    return out


def _digits(s: Any) -> str:
    return re.sub(r"\D", "", _s(s))


def parse_qr_payload(text: Any) -> Dict[str, List[str]]:
    res = {"urls": [], "emails": [], "tels": []}
    seen_u, seen_e, seen_t = set(), set(), set()

    def add_url(v):
        u = normalize_url(_s(v).strip())
        if u and u not in seen_u:
            seen_u.add(u)
            res["urls"].append(u)

    def add_email(v):
        v = _s(v).strip()
        if v and v.lower() not in seen_e:
            seen_e.add(v.lower())
            res["emails"].append(v)

    def add_tel(v):
        v = re.sub(r"^tel:", "", _s(v).strip(), flags=re.I)
        d = _digits(v)
        if d and d not in seen_t:
            seen_t.add(d)
            res["tels"].append(v)

    t = _s(text).strip()
    if not t:
        return res
    if re.match(r"^MECARD:", t, re.I):
        for p in _split_unescaped(t[7:], ";"):
            k = p.find(":")
            if k < 0:
                continue
            key, val = p[:k].strip().upper(), _unescape(p[k + 1:])
            if key == "TEL":
                add_tel(val)
            elif key == "EMAIL":
                add_email(val)
            elif key == "URL":
                add_url(val)
    elif re.match(r"^BEGIN:VCARD", t, re.I):
        unfolded = re.sub(r"\r?\n[ \t]", "", t)
        for line in re.split(r"\r\n|\n|\r", unfolded):
            m = re.match(r"^(?:[A-Za-z0-9-]+\.)?([A-Za-z0-9-]+)(?:;[^:]*)?:(.*)$", line)
            if not m:
                continue
            nm, vv = m.group(1).upper(), re.sub(r"\\([,;:\\])", r"\1", m.group(2))
            if nm == "TEL":
                add_tel(vv)
            elif nm == "EMAIL":
                add_email(vv)
            elif nm == "URL":
                add_url(vv)
    elif re.match(r"^mailto:", t, re.I):
        add_email(unquote(t[7:].split("?")[0]))
    elif re.match(r"^tel:", t, re.I):
        add_tel(t[4:])
    else:
        add_url(t)
    return res


def _url_key(u: Any) -> str:
    k = _s(u).strip().lower()
    k = re.sub(r"^https?://", "", k)
    k = re.sub(r"^www\.", "", k)
    return re.sub(r"/+$", "", k)


def _lines(s: Any) -> List[str]:
    return [x.strip() for x in re.split(r"\r?\n", _s(s)) if x.strip()]


def _append_candidates(memo: str, cands: List[str]):
    have = set(_lines(memo))
    added = []
    for c in cands:
        if c not in have:
            have.add(c)
            added.append(c)
    if not added:
        return memo, []
    return memo + ("\n" if memo else "") + "\n".join(added), added


def merge_contact_links(existing: Dict[str, Any], found: Dict[str, Any], label: str = "[QR候補]") -> Dict[str, Any]:
    existing = existing or {}
    ex = {k: _s(existing.get(k)) for k in SLOT_ORDER + ["memo"]}
    found = found or {}
    updates: Dict[str, str] = {}
    cands: List[str] = []
    other_list: List[str] = []
    ex_other = _lines(ex["other"])
    ex_other_keys = {_url_key(l) for l in ex_other}

    def cand(slot, v):
        cands.append("%s %s: %s" % (label, SLOT_LABEL[slot], v))

    def put_single(slot, v, same):
        cur = updates.get(slot) or ex[slot]
        if not cur:
            updates[slot] = v
        elif not same(cur, v):
            cand(slot, v)

    def put_other(u):
        if ex_other:
            if _url_key(u) not in ex_other_keys:
                cand("other", u)
            return
        if any(_url_key(x) == _url_key(u) for x in other_list):
            return
        other_list.append(u)

    def url_same(a, b):
        return _url_key(a) == _url_key(b)

    for u in found.get("urls") or []:
        kind = classify_url(u)
        if kind in ("line", "instagram", "x", "facebook", "youtube", "linkedin"):
            put_single(kind, u, url_same)
        elif kind == "web":
            cur = updates.get("hp") or ex["hp"]
            if not cur:
                updates["hp"] = u
            elif not url_same(cur, u):
                put_other(u)
        elif kind == "other":
            put_other(u)
    for e in found.get("emails") or []:
        e = _s(e).strip()
        if e:
            put_single("email", e, lambda a, b: a.strip().lower() == b.strip().lower())
    for t in found.get("tels") or []:
        t = _s(t).strip()
        d = _digits(t)
        if not d:
            continue
        if d in (_digits(ex["tel"]), _digits(ex["mobile"]), _digits(updates.get("tel")), _digits(updates.get("mobile"))):
            continue
        slot = "mobile" if re.match(r"^0[789]0", d) else "tel"
        put_single(slot, t, lambda a, b: _digits(a) == _digits(b))
    if other_list:
        updates["other"] = "\n".join(other_list)
    memo, added = _append_candidates(ex["memo"], cands)
    return {"updates": updates, "candidates": added, "memo": memo, "changed": bool(updates) or bool(added)}


def merge_qr_into_card(card: Dict[str, Any], payloads: List[Any]) -> Dict[str, Any]:
    out = dict(card or {})
    if not payloads:
        return out
    found = {"urls": [], "emails": [], "tels": []}
    for p in payloads:
        r = parse_qr_payload(p)
        for k in found:
            found[k] = found[k] + r[k]
    qr = merge_contact_links({}, found)
    cands = list(qr["candidates"])
    for slot in SLOT_ORDER:
        if slot not in qr["updates"]:
            continue
        nv, key = qr["updates"][slot], CARD_KEY[slot]
        cur = _s((card or {}).get(key)).strip()
        if slot in ("other", "youtube", "linkedin"):  # 専用キーが無いので otherUrls へ(取込側で再分類される)
            lst = _lines(out.get(key))
            seen = {_url_key(l) for l in lst}
            for l in _lines(nv):
                if _url_key(l) not in seen:
                    seen.add(_url_key(l))
                    lst.append(l)
            out[key] = "\n".join(lst)
            continue
        if slot == "email":
            same = cur.lower() == nv.lower()
        elif slot in ("tel", "mobile"):
            same = _digits(cur) == _digits(nv)
        else:
            same = _url_key(cur) == _url_key(nv)
        if not cur:
            out[key] = nv
        elif not same:
            out[key] = nv
            cands.append("[AI候補] %s: %s" % (SLOT_LABEL[slot], cur))
    memo, added = _append_candidates(_s((card or {}).get("memo")), cands)
    if added:
        out["memo"] = memo
    return out
