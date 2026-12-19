#!/usr/bin/env python3
"""
Before each release: what does this build show differently than the last one?

    python tests/release_check.py <vault folder> [last release's tag]

Runs lists.js (needs Chrome, no Node, no Obsidian; opens no window) on tricky and random
notes, then on every note of the vault: reading only, nothing leaves the computer. Lists
each note whose card or open list looks different than with the last release. Every one of
them must be meant; none when the release isn't about what notes show. Also lists notes
whose file is broken (e.g. properties that aren't at the top any more).
"""
import html
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CHROME = next((p for p in (os.environ.get("CHROME", ""), r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                           r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                           "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome") if p and Path(p).exists()), None)

RUN = """
const out = { problems: {}, wrong: [], changed: [] };
try {
    const builds = Object.fromEntries(Object.entries(DATA.builds).map(([name, source]) => [name, loadBuild(source)]));
    out.problems = selfCheck(builds.now);
    const look = (build, text) => { const s = shows(build, text); return {
        card: s.card.map(i => i.depth + i.text), list: s.list.map(i => i.depth + i.text), ticked: [s.cardTicked, s.inSection] }; };
    for (const [path, text] of Object.entries(DATA.notes)) {
        const what = problem(builds.now, text);
        if (what) out.wrong.push([path, what]);
        const a = look(builds.before, text), b = look(builds.now, text);
        const parts = ['card', 'list', 'ticked'].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
        if (parts.length) out.changed.push([path, parts, a.ticked, b.ticked]);
    }
} catch (e) { out.error = e.stack; }
document.getElementById('out').textContent = JSON.stringify(out);
"""


# A block of properties that isn't at the very top (or whose "---" got text glued to it):
# Obsidian doesn't read it as properties, and shows it as big text in the note.
PROPERTIES_IN_TEXT = re.compile(r"(?m)^.*---\n(?:(?:keep_\w+|tags|aliases|cssclasses):.*\n(?:  - .*\n)*)+(?:---|\.\.\.)$")


def broken(text):
    """What's wrong with a note's file itself, or None."""
    body = text
    if text.startswith("---\n"):
        end = re.search(r"(?m)^(?:---|\.\.\.)$", text[4:])
        if not end:
            return "its properties have no end"
        body = text[4 + end.end():]
    if PROPERTIES_IN_TEXT.search(body):
        return "properties in its text, not at the top"
    return None


def git(*args):
    return subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, check=True).stdout.decode("utf-8")


def main():
    vault = Path(sys.argv[1])
    tag = sys.argv[2] if len(sys.argv) > 2 else git("describe", "--tags", "--abbrev=0").strip()
    notes = {}
    for p in vault.rglob("*.md"):
        rel = p.relative_to(vault)
        if not any(part.startswith(".") for part in rel.parts):
            notes[rel.as_posix()] = p.read_text("utf-8").replace("\r\n", "\n")
    data = {"builds": {"before": git("show", f"{tag}:main.js"), "now": os.environ.get("FKM_BUILD") and git("show", f"{os.environ['FKM_BUILD']}:main.js") or (REPO / "main.js").read_text("utf-8")}, "notes": notes}
    script = (REPO / "tests" / "lists.js").read_text("utf-8")
    page = f"<meta charset=utf-8><pre id=out></pre><script>{script}</script><script>const DATA = {json.dumps(data).replace('</', chr(60) + chr(92) + '/')};{RUN}</script>"
    # The page holds the notes: in a folder of its own, gone right after.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        file = Path(folder) / "check.html"
        file.write_text(page, encoding="utf-8")
        got = subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--disable-background-networking",
                              f"--user-data-dir={Path(folder) / 'profile'}", "--virtual-time-budget=60000", "--dump-dom", file.as_uri()],
                             capture_output=True, timeout=180).stdout.decode("utf-8", "replace")
        file.unlink()
    start = got.find('<pre id="out">') + len('<pre id="out">')
    out = json.loads(html.unescape(got[start:got.find("</pre>", start)]))
    if out.get("error"):
        raise SystemExit(out["error"])
    print(f"Tricky and random notes: {len(out['problems'])} problems")
    for line in out["problems"][:3]:
        print("  FAIL ", line[:300])
    print(f"{len(notes)} notes of the vault: {len(out['wrong'])} problems")
    for path, what in out["wrong"][:10]:
        print("  FAIL ", path, "-", what)
    print(f"Look different than with {tag}: {len(out['changed'])} (each must be meant)")
    for path, parts, before, now in out["changed"][:30]:
        print("       ", path, "-", ", ".join(parts), f"(ticked on the card/in the note: {before} -> {now})")
    # Notes that something (the plugin, a script, a sync) left broken.
    hurt = [(path, what) for path, text in notes.items() if (what := broken(text))]
    # Two copies of one note (a sync bringing back a note renamed on another device did that):
    # the same text in two notes.
    body = lambda text: text[text.index("\n---\n", 3) + 5:] if text.startswith("---\n") and "\n---\n" in text[3:] else text
    seen = {}
    for path, text in sorted(notes.items()):
        b = body(text).strip()
        if len(b) < 200 or path.startswith("copilot/"):
            continue
        if b in seen:
            hurt.append((path, f"the same text as {seen[b]} (two copies of one note?)"))
        else:
            seen[b] = path
    print(f"Notes left broken: {len(hurt)}")
    for path, what in hurt[:20]:
        print("  FAIL ", path, "-", what)
    sys.exit(1 if out["problems"] or out["wrong"] or hurt else 0)


if __name__ == "__main__":
    main()
