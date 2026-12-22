#!/usr/bin/env python3
"""Build the public GYDAC members' fixtures page.

Reads an export of the admin portal's `fixtures` collection (one JSON object per
line, each with `id` and `data`, as the Claude artifact database export gives it)
and writes site/index.html from tools/members_template.html, plus site/fixtures.json and the
coaches' page site/coaches/index.html (from tools/coaches_template.html).

Only fixtures marked "For members" (including "standard needed" and the "by selection" options) or "Club entry" in the admin portal are
included, and only public fields (never the admin's own notes or statuses).

Usage:
  python3 tools/build_members.py data/fixtures.jsonl            # live page
      (also reads data/suggestions.jsonl, the admin portal's `suggestions` collection, if present)
  python3 tools/build_members.py data/fixtures.jsonl --preview  # every fixture except "Not for us"
"""
import json, re, sys, datetime, pathlib
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "tools" / "members_template.html"
OUT = ROOT / "site" / "index.html"
COACH_TEMPLATE = ROOT / "tools" / "coaches_template.html"
COACH_OUT = ROOT / "site" / "coaches" / "index.html"
JSON_OUT = ROOT / "site" / "fixtures.json"
SUGG_OUT = ROOT / "site" / "suggestions.json"
SHARED_NAMES = ["esc", "safe", "CATS", "catC", "MINOR", "tc", "pd", "today", "dayDiff", "fmt", "fD", "fDY"]

PUBLIC = ["title", "category", "level", "date", "endDate", "time", "venue", "ageGroups",
          "events", "fees", "entryUrl", "infoUrl", "closingDate", "entryStatus", "notes"]
FOR_MEMBERS = {"members", "qual", "select", "select-school", "select-county", "select-region", "entry", "share", "shared"}  # share/shared: older status names


def load(path):
    rows = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
            if isinstance(data, dict):
                data = dict(data)
                data["_key"] = str(obj.get("id") or "")
                rows.append(data)
    return rows


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    preview = "--preview" in sys.argv
    if not args:
        sys.exit(__doc__)
    now = datetime.datetime.now(ZoneInfo("Europe/London"))
    today = now.date().isoformat()
    out = []
    for f in load(args[0]):
        status = f.get("status") or "new"
        if preview:
            if status == "skip":
                continue
        elif status not in FOR_MEMBERS and not status.startswith("select"):
            continue
        end = (f.get("endDate") or f.get("date") or "")[:10]
        if end and end < today:
            continue
        item = {k: str(f[k]).strip() for k in PUBLIC if isinstance(f.get(k), str) and f[k].strip()}
        item["key"] = re.sub(r"[^a-z0-9-]", "", f.get("_key", "").lower())
        if isinstance(f.get("focus"), list):
            item["focus"] = [{k: str(x.get(k, "")).strip() for k in ("coach", "group", "text")} for x in f["focus"] if isinstance(x, dict) and str(x.get("coach", "")).strip()]
        if isinstance(f.get("groups"), list):
            item["groups"] = [str(g) for g in f["groups"]]
        if not item.get("title"):
            continue
        if status == "entry":
            item["clubEntry"] = True
        if status == "qual":
            item["standard"] = True
        if status.startswith("select"):
            item["selection"] = status.split("-", 1)[1] if "-" in status else "any"
        out.append(item)
    out.sort(key=lambda x: (x.get("date") or "9999", x["title"].lower()))
    payload = {"generated": now.isoformat(timespec="minutes"), "preview": preview, "fixtures": out}
    data = json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c")
    updated = f"{now:%a} {now.day} {now:%b %Y}, {now:%H:%M}"
    html = TEMPLATE.read_text(encoding="utf-8")
    assert html.count("__DATA__") == 1
    html = html.replace("__DATA__", data).replace("__UPDATED__", updated)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print(f"wrote {OUT} with {len(out)} fixtures{' (preview)' if preview else ''}")
    if preview:
        return
    # fixtures.json: read by the coaches' page, and used once to copy the admin focuses into Cloudflare storage
    JSON_OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=0), encoding="utf-8")
    # suggestions.json: what happened to each link coaches suggested (read by the coaches' page and by
    # /api/suggestions, which then marks them done and adds requested targets)
    statuses = {f.get("_key", ""): (f.get("status") or "new") for f in load(args[0])}
    live = lambda st: st in FOR_MEMBERS or st.startswith("select")
    sugg_path = pathlib.Path(args[0]).with_name("suggestions.jsonl")
    done = []
    if sugg_path.exists():
        for s in load(sugg_path):
            sid = re.sub(r"[^A-Za-z0-9-]", "", str(s.get("id") or s.get("_key") or ""))[:40]
            if not sid:
                continue
            key = re.sub(r"[^a-z0-9-]", "", str(s.get("fixtureKey") or "").lower())
            st = statuses.get(key)
            state = "none" if not key or st is None else "live" if live(st) else "declined" if st == "skip" else "review"
            done.append({"id": sid, "result": str(s.get("result") or ""), "fixtureKey": key if st is not None else "",
                         "title": str(s.get("title") or "")[:200], "date": str(s.get("date") or "")[:10],
                         "state": state, "message": str(s.get("message") or "")[:300]})
    SUGG_OUT.write_text(json.dumps({"generated": now.isoformat(timespec="minutes"), "suggestions": done}, ensure_ascii=False, indent=0), encoding="utf-8")
    # coaches' page: shares the members' page styles and helpers (title case, dates, training groups)
    base_css = re.search(r"<style>.*?</style>", html, re.S).group(0)
    lines = TEMPLATE.read_text(encoding="utf-8").splitlines()
    shared = [l for l in lines if any(l.startswith(f"const {n}=") for n in SHARED_NAMES)]
    start = next(i for i, l in enumerate(lines) if l.startswith("const GROUPS="))
    end = next(i for i, l in enumerate(lines) if l.startswith("const gInfo="))
    shared += lines[start:end + 1]
    assert len(shared) >= len(SHARED_NAMES) + 3, "shared helpers not found in the members' template"
    page = COACH_TEMPLATE.read_text(encoding="utf-8")
    assert page.count("__BASECSS__") == 1 and page.count("__SHARED__") == 1
    page = page.replace("__BASECSS__", base_css).replace("__SHARED__", "\n".join(shared))
    COACH_OUT.parent.mkdir(parents=True, exist_ok=True)
    COACH_OUT.write_text(page, encoding="utf-8")
    print(f"wrote {JSON_OUT}, {SUGG_OUT} ({len(done)} checked suggestions) and {COACH_OUT}")


if __name__ == "__main__":
    main()
