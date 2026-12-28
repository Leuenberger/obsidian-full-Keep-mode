#!/usr/bin/env python3
"""
Random testing of Full Keep Mode: thousands of made-up sessions (typing, Enter, dragging,
ticking, pasting, undoing...) in the test vault's editor, and after every step the rules
that must always hold: nothing typed gets lost, nothing vanishes from the list, the cursor
stays at the text, everything is lined up, the card shows what the note shows, undo brings
everything back. Each failure is boiled down to the few steps that make it happen.

    python -X utf8 tests/monkey.py [--minutes 5] [--seed 1] [--phone] [--board] [--vault <folder>] [--compare <tag>]

--board    the board instead of the editor: cards, pop-ups, changes from other devices
--vault    also on notes shaped like a vault's real ones (their letters and digits are
           swapped for others before they get here; that vault is only read)
--compare  no rules, but: the same sessions with the plugin as released under <tag> and as
           it is now. Every note that comes out differently is listed; each must be meant.
"""
import argparse
import json
import random
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import live_test as lt  # noqa: E402  (its connection, to the test vault only)

ob = lt.ob
HERE = Path(__file__).resolve().parent
REPO = HERE.parent


def corpus(vault, count=150):
    """Pieces of a vault's checklists, with other letters and digits in them."""
    rnd = random.Random(7)
    swap = lambda m: rnd.choice("abcdefghijklmnopqrstuvwxyz") if m.group().isalpha() else rnd.choice("0123456789")
    pieces = []
    for p in sorted(Path(vault).rglob("*.md")):
        if any(part.startswith(".") for part in p.relative_to(vault).parts):
            continue
        lines = p.read_text("utf-8").replace("\r\n", "\n").split("\n")
        if lines[0] == "---" and "---" in lines[1:]:
            lines = lines[lines.index("---", 1) + 1:]
        for k in range(0, len(lines), 18):
            piece = lines[k:k + 18]
            while piece and not re.match(r"[-*+] \[.\] ", piece[0]):
                piece = piece[1:]  # (a list starts at its top level)
            if sum(bool(re.match(r"[ \t]*[-*+] \[.\]", line)) for line in piece) < 4 or any("```" in line for line in piece):
                continue
            marks = re.compile(r"(?<![\w\[])\[.\](?!\()|[^\W_]")
            text = "\n".join(marks.sub(lambda m: m.group() if len(m.group()) > 1 else swap(m), line[:160]) for line in piece)
            pieces.append(re.sub(r"!\[\[", "[[", text) + "\n")
    rnd.shuffle(pieces)
    return pieces[:count]


def load(source=None):
    """Start the plugin afresh (the working copy's build, or the one given) and load the testers."""
    path = ob.js("return app.vault.adapter.getFullPath(app.vault.configDir + '/plugins/full-keep-mode/main.js');")
    if source is None:  # (the working copy's styles too)
        source = (REPO / "main.js").read_bytes()
        Path(path).with_name("styles.css").write_bytes((REPO / "styles.css").read_bytes())
    Path(path).write_bytes(source)
    ob.js("await app.plugins.disablePlugin('full-keep-mode'); await app.plugins.enablePlugin('full-keep-mode'); await new Promise(r => setTimeout(r, 1500)); return 1;")
    for name in ("lists.js", "monkey.js", "monkey_board.js"):
        script = (HERE / name).read_text("utf-8")
        if name == "lists.js":
            script = "(() => {" + script + "; Object.assign(window, { loadBuild, problem }); })()"
        out = ob.call("Runtime.evaluate", expression=script)
        if "exceptionDetails" in out:
            raise SystemExit(f"{name}: {out['exceptionDetails']['exception']['description']}")
    # (No bringing the window to the front: the page acts as if it were, see live_test.Obsidian.)
    ob.js("require('@electron/remote').getCurrentWebContents().setBackgroundThrottling(false); return 1;")


def show(text):
    return text.replace("\t", "→").replace(" ", "⍽")


# Known, and left as it is until it's decided (regular expressions of what's reported).
KNOWN = []


def cursor(text, head):
    """The text with the cursor in it (Obsidian counts an emoji as two)."""
    raw = text.encode("utf-16-le", "surrogatepass")
    return raw[:2 * head].decode("utf-16-le", "replace") + "|" + raw[2 * head:].decode("utf-16-le", "replace")


def group(rule):
    return re.sub(r'\([^)]*\)|"[^"]*"|-?\d+(,\d+)*', "#", rule)


def hunt(args, pieces):
    ob.js("return await window.__monkey.open();")
    found, sessions, steps, seed = {}, 0, 0, args.seed
    until = time.time() + args.minutes * 60
    ob.js(f"window.__pieces = {json.dumps(pieces)}; window.__known = {json.dumps(KNOWN + args.known)}; return 1;")
    try:
        while time.time() < until:
            out = ob.js(f"return await window.__monkey.run({seed}, 15, window.__pieces);")
            seed, sessions, steps = out["next"], sessions + out["sessions"], steps + out["steps"]
            for f in out["failures"]:
                key = group(f["rule"])
                found.setdefault(key, []).append(f)
            if out.get("crashed"):
                ob.js("await window.__monkey.close(); return await window.__monkey.open();")
        print(f"{sessions} sessions, {steps} steps (seeds {args.seed}-{seed - 1}): {sum(map(len, found.values()))} failures of {len(found)} kinds")
        for key, fails in sorted(found.items(), key=lambda kv: -len(kv[1]))[:15]:
            f = min(fails, key=lambda x: x["step"])
            if f["rule"].startswith("crash"):
                print(f"\n  {len(fails)}x  {f['rule']}\n      seeds {[x['seed'] for x in fails][:8]}\n      last: {show(f['before']['text'])!r}\n      {f['after']['text']}")
                continue
            try:
                f = ob.js(f"return await window.__monkey.shrunk({f['seed']}, window.__pieces);") or f
            except Exception as e:  # noqa: BLE001  (shown as found, then)
                print("   (not boiled down:", str(e)[:80], ")")
            print(f"\n  {len(fails)}x  {f['rule']}")
            odd = {k: v for k, v in f["settings"].items() if v not in (True, 1)}
            print(f"      seed {f['seed']}, after: {' '.join(a['kind'] for a in f.get('actions', [])) or f['did']}" + (f"   settings {odd}" if odd else ""))
            b, a = f["before"], f["after"]
            mark = lambda n: show(cursor(n["text"], n["head"]) if "head" in n else n["text"])
            print("      before:", repr(mark(b))[:420])
            print("      after: ", repr(mark(a))[:420])
    finally:
        ob.js("return await window.__monkey.close();")
    return len(found)


def hunt_board(args, _):
    """The board: cards, pop-ups, changes from other devices."""
    found, steps, seed = {}, 0, args.seed
    # A board that fits the screen, then one that's much taller (only the cards near the screen are drawn).
    for notes in (7, 45):
        wrong, until = ob.js(f"return await window.__monkeyBoard.open({json.dumps(lt.BOARD)}, {notes});"), time.time() + args.minutes * 30
        try:
            if wrong:
                found.setdefault(group(wrong), []).append({"rule": wrong, "seed": 0, "kind": f"(opened, {notes} notes)"})
            while time.time() < until:
                out = ob.js(f"return await window.__monkeyBoard.run({seed}, 20);")
                seed, steps = out["next"], steps + out["steps"]
                for f in out["failures"]:
                    found.setdefault(group(f["rule"]), []).append({**f, "kind": f["kind"] + ("" if notes == 7 else " on a tall board")})
        finally:
            ob.js("return await window.__monkeyBoard.close();")
    print(f"board: {steps} steps: {sum(map(len, found.values()))} failures of {len(found)} kinds")
    for fails in sorted(found.values(), key=len, reverse=True):
        print(f"  {len(fails)}x  {fails[0]['rule'][:260]}   (after: {', '.join(sorted({f['kind'] for f in fails}))}; seeds {[f['seed'] for f in fails][:6]})")
    return len(found)


def compare(args, pieces):
    """The same sessions with a released build and the working copy's."""
    now = (REPO / "main.js").read_bytes()
    old = subprocess.run(["git", "-C", str(REPO), "show", f"{args.compare}:main.js"], capture_output=True, check=True).stdout
    seeds = list(range(args.seed, args.seed + int(args.minutes * 60)))
    traces = {}
    try:
        for name, build in (("old", old), ("now", now)):
            load(build)
            ob.js(f"window.__pieces = {json.dumps(pieces)}; return await window.__monkey.open();")
            got = {}
            for k in range(0, len(seeds), 20):
                got.update(ob.js(f"return await window.__monkey.traces({json.dumps(seeds[k:k + 20])}, window.__pieces);"))
            ob.js("return await window.__monkey.close();")
            traces[name] = got
    finally:
        load(now)
    differ = {}
    for seed in map(str, seeds):
        a, b = traces["old"][seed], traces["now"][seed]
        k = next((i for i in range(max(len(a), len(b))) if i >= len(a) or i >= len(b) or a[i] != b[i]), None)
        if k is not None:
            kind = (b[k] if k < len(b) else a[k]).split(" ", 1)[0]
            differ.setdefault(kind, []).append((seed, a[k] if k < len(a) else "(ended)", b[k] if k < len(b) else "(ended)"))
    print(f"{len(seeds)} sessions with {args.compare} and now: {sum(map(len, differ.values()))} come out differently (each must be meant)")
    for kind, cases in differ.items():
        seed, a, b = min(cases, key=lambda c: len(c[1]))
        print(f"\n  {len(cases)}x after {kind}, e.g. seed {seed}\n      {args.compare}: {show(a)[:300]!r}\n      now:    {show(b)[:300]!r}")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--minutes", type=float, default=5)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--phone", action="store_true")
    parser.add_argument("--board", action="store_true")
    parser.add_argument("--vault")
    parser.add_argument("--compare")
    parser.add_argument("--known", action="append", default=[], help="a rule (regular expression) to leave out")
    options = parser.parse_args()
    shaped = corpus(options.vault) if options.vault else []
    if options.phone:
        import phone_test as pt  # noqa: E402
        pt.phone_layout(True)
    try:
        load()
        sys.exit(1 if (compare if options.compare else hunt_board if options.board else hunt)(options, shaped) else 0)
    finally:
        if options.phone:
            pt.phone_layout(False)
