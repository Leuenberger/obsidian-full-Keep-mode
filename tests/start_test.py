#!/usr/bin/env python3
"""
Which tabs are there after Obsidian starts? With the board as home screen there must never be
one board more than before, whatever tabs were open the last time.

    python -X utf8 tests/start_test.py [--phone]

Like live_test.py (same Obsidian, same test vault). Obsidian's page really starts again for
each case: only then the tabs in the background aren't loaded yet. The tabs from before are
put back at the end.
"""
import json
import sys
import time

import live_test
import monkey
from phone_test import phone_layout

ob = live_test.ob
js = ob.js
PHONE = "--phone" in sys.argv
NOTE, TABLE = "Start test.md", "Start test.base"
B, A, N, E, P, T = "board", "archive", "note", "empty", "pinned board", "table"
# What: the tabs, which one is in front, beside each other (else in one row)? -> after a start
# (B board, A archive, N note, E empty, T another file's table; * in front).
CASES = [
    ("only a board", [B], 0, False, "B*"),
    ("the board behind a note", [B, N], 1, False, "B* N"),
    ("the board behind an empty tab", [B, E], 1, False, "B*" if PHONE else "B* E"),  # (phones close it)
    ("a note behind the board", [B, N], 0, False, "B* N"),
    ("only a note", [N], 0, False, "N B*"),
    ("only an empty tab", [E], 0, False, "B*"),
    ("the same board twice", [B, B], 1, False, "B*"),
    ("the same board three times, and a note", [B, B, N, B], 2, False, "B* N"),
    ("the archive behind the board", [B, A], 0, False, "B* A"),
    ("the archive in front", [B, A], 1, False, "B A*"),
    ("the archive behind a note", [A, N], 1, False, "A N B*"),
    ("a pinned board and another", [B, P, N], 2, False, "B* B N"),
    ("a table behind a note", [T, N], 1, False, "T N B*"),
    ("a table and the board behind a note", [T, B, N], 2, False, "T B* N"),
]
if not PHONE:  # (phones have one row of tabs)
    CASES += [
        ("the board beside a note", [N, B], 0, True, "N B*"),
        ("two boards beside each other", [B, B], 0, True, "B* B"),
    ]

SET_UP = """
const { kinds, front, beside, archive, path, table } = CASE;
const board = await app.plugins.plugins['full-keep-mode'].findBoardFile();
if (!app.vault.getAbstractFileByPath(path)) await app.vault.create(path, 'A test note\\n');
if (!app.vault.getAbstractFileByPath(table)) await app.vault.create(table, 'views:\\n  - type: table\\n    name: Table\\n  - type: keep-board\\n    name: Cards\\n');
const tab = (kind, i) => ({ id: 'starttab' + i, type: 'leaf', ...(kind.startsWith('pinned') && { pinned: true }), state: {
    note: { type: 'markdown', state: { file: path, mode: 'source', source: false } },
    empty: { type: 'empty', state: {} },
    archive: { type: 'bases', state: { file: board.path, viewName: archive } },
    table: { type: 'bases', state: { file: table, viewName: 'Table' } },
}[kind] ?? { type: 'bases', state: { file: board.path } } });
const rows = beside ? kinds.map((kind, i) => ({ id: 'startrow' + i, type: 'tabs', children: [tab(kind, i)] }))
    : [{ id: 'startrow', type: 'tabs', children: kinds.map(tab), currentTab: front }];
await app.workspace.changeLayout({ ...app.workspace.getLayout(), active: 'starttab' + front,
    main: { id: 'startmain', type: 'split', direction: 'vertical', children: rows } });
await sleep(200);
await app.workspace.saveLayout();
"""
TABS = """
const out = [];
app.workspace.iterateRootLeaves(leaf => {
    const { type, state } = leaf.getViewState(), front = leaf === app.workspace.getMostRecentLeaf();
    const drawn = type !== 'bases' || leaf.view.containerEl.querySelector('.fkm-board');
    out.push((type === 'bases' ? (/archiv/i.test(state?.viewName) ? 'A' : state?.viewName === 'Table' ? 'T' : 'B') : { markdown: 'N', empty: 'E' }[type] ?? type)
        + (front ? '*' : '') + (front && !drawn ? '(not drawn)' : ''));
});
return out.join(' ');
"""


def start():
    """Obsidian's page starts again; the tabs once nothing has changed for a second."""
    js("window.__before = true; return 1;")
    ob.call("Page.reload")
    tabs, since = None, time.time()
    for _ in range(400):
        time.sleep(.1)
        try:
            now = js("if (window.__before || !app.plugins?.plugins?.['full-keep-mode']?._loaded || !app.workspace.layoutReady) return null;" + TABS)
        except (RuntimeError, AttributeError):  # (in between there's no page)
            now = None
        if now is None or now != tabs:
            tabs, since = now, time.time()
        elif time.time() - since > 1:
            return tabs
    raise SystemExit("Obsidian didn't start again")


def main():
    monkey.load()
    if PHONE:
        phone_layout(True)
    archive = js("return (await app.vault.read(await app.plugins.plugins['full-keep-mode'].findBoardFile())).match(/name: (Archiv.*)/)[1];")
    before = js("return app.workspace.getLayout();")
    failed = 0
    try:
        for name, kinds, front, beside, want in CASES:
            js(SET_UP.replace("CASE", json.dumps({"kinds": kinds, "front": front, "beside": beside, "archive": archive, "path": NOTE, "table": TABLE})))
            got = start()
            if got == want and front:  # and the next time, closed as it is now
                js("await app.workspace.saveLayout(); return 1;")
                got = start()
            failed += got != want
            print(f"  {'PASS' if got == want else 'FAIL'}  {name}" + ("" if got == want else f"   (is: {got}, should be: {want})"), flush=True)
        # The side menu, a label or a reminder shows the board that's open, also one not loaded yet.
        js(SET_UP.replace("CASE", json.dumps({"kinds": [B, N], "front": 1, "beside": False, "archive": archive, "path": NOTE, "table": TABLE})))
        js("const plugin = app.plugins.plugins['full-keep-mode']; plugin.settings.boardAsHome = false; await plugin.saveSettings();")
        try:
            behind = start()
            js("await app.plugins.plugins['full-keep-mode'].showOnBoard('notes');")
            got = f"{behind} -> {js(TABS)}"
        finally:
            js("const plugin = app.plugins.plugins['full-keep-mode']; plugin.settings.boardAsHome = true; await plugin.saveSettings();")
        failed += got != "B N* -> B* N"
        print(f"  {'PASS' if got == 'B N* -> B* N' else 'FAIL'}  the side menu takes the board behind a note" + ("" if got == "B N* -> B* N" else f"   (is: {got})"))
    finally:
        js(f"await app.workspace.changeLayout({json.dumps(before)}); await app.workspace.saveLayout();"
           f"for (const path of {json.dumps([NOTE, TABLE])}) {{ const file = app.vault.getAbstractFileByPath(path); if (file) await app.vault.trash(file, false); }}")
        if PHONE:
            phone_layout(False)
    print(f"{len(CASES) + 1 - failed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
