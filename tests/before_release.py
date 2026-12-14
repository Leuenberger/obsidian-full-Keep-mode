#!/usr/bin/env python3
"""
Everything that has to be fine before a release, in one go (about 30 minutes; the test
vault open in an Obsidian started with --remote-debugging-port=9222, the screen on):

    python -X utf8 tests/before_release.py <vault> [--minutes 4]

The vault's notes are only read. The random sessions are new ones every time. What comes
out differently than with the last release ("compare", "look different") isn't a failure,
but each of it must be meant.
"""
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
vault = sys.argv[1]
minutes = sys.argv[sys.argv.index("--minutes") + 1] if "--minutes" in sys.argv else "4"
tag = subprocess.run(["git", "-C", str(HERE), "describe", "--tags", "--abbrev=0"], capture_output=True, text=True, check=True).stdout.strip()
seed = int(time.time()) % 10_000_000  # sessions never tried before


def monkey(*args):
    return ["monkey.py", "--minutes", minutes, "--seed", str(seed), *args]


STEPS = [
    ("the vault's notes, read by the old and the new version", ["release_check.py", vault, tag]),
    ("fixed tests", ["live_test.py"]),
    ("fixed tests, phone", ["phone_test.py"]),
    ("random editing", monkey("--vault", vault)),
    ("random use of the board", monkey("--board")),
    ("random editing, phone", monkey("--vault", vault, "--phone")),
    ("random use of the board, phone", monkey("--board", "--phone")),
    (f"the same random editing with {tag} and now", monkey("--vault", vault, "--compare", tag)),
]
failed = []
for name, (script, *args) in STEPS:
    print(f"\n######## {name}", flush=True)
    run = subprocess.run([sys.executable, "-X", "utf8", str(HERE / script), *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    lines = (run.stdout + run.stderr).splitlines()
    if script in ("live_test.py", "phone_test.py"):  # of these only what matters
        lines = [line for line in lines if "FAIL" in line or "skipped" in line or "Error" in line] + lines[-1:]
        if any("skipped" in line for line in lines):
            run.returncode = 1
    print("\n".join(line[:500] for line in lines), flush=True)
    if run.returncode:
        failed.append(name)
print("\n" + (f"NOT READY: {', '.join(failed)}" if failed else "Everything passed; see above what's different."))
sys.exit(1 if failed else 0)
