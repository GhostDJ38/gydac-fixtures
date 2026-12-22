#!/usr/bin/env python3
"""Build the public GYDAC members' fixtures page.

Reads an export of the admin portal's `fixtures` collection (one JSON object per
line, each with `id` and `data`, as the Claude artifact database export gives it)
and writes site/index.html from tools/members_template.html.

Only fixtures marked "For members" (including "standard needed" and the "by selection" options) or "Club entry" in the admin portal are
included, and only public fields (never the admin's own notes or statuses).

Usage:
  python3 tools/build_members.py data/fixtures.jsonl            # live page
  python3 tools/build_members.py data/fixtures.jsonl --preview  # every fixture except "Not for us"
"""
import json, re, sys, datetime, pathlib
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "tools" / "members_template.html"
OUT = ROOT / "site" / "index.html"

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


if __name__ == "__main__":
    main()
