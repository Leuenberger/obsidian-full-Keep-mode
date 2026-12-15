#!/usr/bin/env python3
"""
After anything that changes a vault's notes in bulk (an import, a script that tidies them
up): did any text of the Google Keep notes get lost on the way?

    python tests/import_check.py <vault folder> <Keep backup: the JSON of tools/keep_export.py>

For each note of the vault that came from Keep (it has keep_url), every letter and digit of
the Keep note - title, text, list items, labels - must still be in the note's file: in its
text, its properties or its name (links don't count: the import turns links to other Keep
notes into links to notes). Reads only; prints file names and counts, never note text.
Notes changed since the import are listed apart: a difference there can be an edit.
"""
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime

URL = re.compile(r"https?://\S+")


def letters(text):
    return Counter(ch for ch in URL.sub(" ", text).lower() if ch.isalnum())


def main():
    vault, backup_path = sys.argv[1], sys.argv[2]
    backup = json.load(open(backup_path, encoding="utf-8"))
    labels = {label.get("mainId"): label.get("name") for label in backup.get("labels", [])}
    nodes = backup["nodes"]
    kids, by_id = {}, {}
    for node in nodes:
        kids.setdefault(node.get("parentId"), []).append(node)
        for key in ("serverId", "id"):
            if node.get(key):
                by_id[node[key]] = node
    alive = lambda node: str((node.get("timestamps") or {}).get("trashed", "1970")).startswith("1970")

    def keep_text(node):
        parts = [node.get("title") or "", node.get("text") or ""]
        stack = list(kids.get(node.get("id"), []))
        while stack:
            kid = stack.pop()
            if alive(kid):
                parts.append(kid.get("text") or "")
                stack += kids.get(kid.get("id"), [])
        for label in node.get("labelIds") or []:
            if isinstance(label, dict) and str(label.get("deleted", "1970")).startswith("1970") and label.get("labelId") in labels:
                parts.append(labels[label["labelId"]])
        return "\n".join(parts)

    lost, edited, complete = [], [], 0
    for folder, dirs, files in os.walk(vault):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in files:
            if not name.endswith(".md"):
                continue
            path = os.path.join(folder, name)
            text = open(path, encoding="utf-8").read()
            url = re.search(r'^keep_url: "?https://keep\.google\.com/#NOTE/([^"\s]+)', text, re.M)
            if not url or url.group(1) not in by_id:
                continue
            gone = sum((letters(keep_text(by_id[url.group(1)])) - letters(text + "\n" + name[:-3])).values())
            if not gone:
                complete += 1
                continue
            updated = re.search(r"^keep_updated: (\S+)", text, re.M)
            untouched = False
            if updated:
                try:
                    untouched = abs(os.path.getmtime(path) - datetime.fromisoformat(updated.group(1)).timestamp()) < 5
                except ValueError:
                    pass
            (lost if untouched else edited).append((os.path.relpath(path, vault), gone))
    print(f"Notes from Keep with all their text: {complete}")
    print(f"Text lost, note not changed since the import: {len(lost)}")
    for path, n in sorted(lost, key=lambda x: -x[1]):
        print(f"  FAIL  {path} ({n} letters)")
    print(f"Letters missing, note changed since (an edit?): {len(edited)}")
    for path, n in sorted(edited, key=lambda x: -x[1])[:30]:
        print(f"        {path} ({n} letters)")
    sys.exit(1 if lost else 0)


if __name__ == "__main__":
    main()
