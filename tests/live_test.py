#!/usr/bin/env python3
"""
Live tests for Full Keep Mode, run against a real, running Obsidian.

Start Obsidian with its debugging port open (close it first):
    Windows:  "%LOCALAPPDATA%\\Programs\\Obsidian\\Obsidian.exe" --remote-debugging-port=9222
    macOS:    open -a Obsidian --args --remote-debugging-port=9222
Then, with the plugin enabled in the open vault:
    pip install websocket-client
    python tests/live_test.py

The tests only use temporary notes (created in a "Full Keep Mode tests" folder
and moved to the trash afterwards). Open pop-ups are hidden while they run.
Mouse drags use real input events, so keep the Obsidian window visible.
"""
import itertools
import json
import os
import sys
import time
import urllib.request

import websocket

PORT = int(os.environ.get("FKM_PORT", "9222"))
FOLDER = "Full Keep Mode tests"
# The tests run in a vault of their own, never in a vault with real notes: open it in
# Obsidian next to yours (its window title names it). FKM_VAULT picks another one.
VAULT = os.environ.get("FKM_VAULT", "Full Keep Mode test vault")


class Obsidian:
    def __init__(self):
        pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list"))
        windows = [p for p in pages if p["type"] == "page" and p["url"].startswith("app://obsidian.md")]
        page = next((p for p in windows if f" - {VAULT} - Obsidian" in p["title"]), None)
        if page is None:
            raise SystemExit(f'The vault "{VAULT}" is not open in Obsidian (open: {[p["title"] for p in windows]}). '
                             "The tests only run in their own vault, so they can't touch real notes.")
        self.ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=60, suppress_origin=True)
        self.ids = itertools.count(1)
        # The page acts as if its window were in front, also while someone works in another one.
        self.call("Emulation.setFocusEmulationEnabled", enabled=True)

    def call(self, method, **params):
        msg_id = next(self.ids)
        self.ws.send(json.dumps({"id": msg_id, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == msg_id:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg["result"]

    def js(self, code):
        res = self.call("Runtime.evaluate", expression=f"(async () => {{ {code} }})()",
                        awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in res:
            raise RuntimeError(res["exceptionDetails"]["exception"]["description"])
        return res["result"].get("value")

    def mouse(self, kind, x, y, buttons=1):
        self.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="left",
                  buttons=buttons if kind != "mouseReleased" else 0, clickCount=1)


ob = Obsidian()
results = []


def check(name, condition, detail=""):
    results.append((name, bool(condition), detail))
    print(f"  {'PASS' if condition else 'FAIL'}  {name}" + (f"   ({detail})" if detail and not condition else ""))


# ----- helpers running inside Obsidian -------------------------------------------------------

PRELUDE = f"""
const wait = ms => new Promise(r => setTimeout(r, ms));
const FOLDER = {json.dumps(FOLDER)};
// A new tab for the test alone. Obsidian's getLeaf('tab') hands back the tab in front when that
// one is empty: a test closing "its" tab would then close the main area's last tab, and the
// next getLeaf('tab') fails ("No tab group found").
const newTab = () => {{
    const ws = app.workspace, old = new Set();
    ws.iterateRootLeaves(l => {{ old.add(l); }});
    const leaf = ws.getLeaf('tab');
    return old.has(leaf) ? ws.createLeafInParent(leaf.parent, leaf.parent.children.indexOf(leaf) + 1) : leaf;
}};
"""


def open_note(name, content, settings=None):
    """Create/overwrite a test note, open it in a tab, put the cursor at the end."""
    ob.js(PRELUDE + f"""
    const plugin = app.plugins.plugins["full-keep-mode"];
    window.__tcSaved ??= JSON.stringify(plugin.settings);
    Object.assign(plugin.settings, JSON.parse({json.dumps(json.dumps(settings or {}))}));
    plugin.refreshEditors();
    if (!app.vault.getAbstractFileByPath(FOLDER)) await app.vault.createFolder(FOLDER);
    const path = FOLDER + "/" + {json.dumps(name)} + ".md";
    for (const l of app.workspace.getLeavesOfType("markdown")) if (l.view.file?.path?.startsWith(FOLDER + "/")) l.detach();
    let f = app.vault.getAbstractFileByPath(path);
    if (f) await app.vault.modify(f, {json.dumps(content)}); else f = await app.vault.create(path, {json.dumps(content)});
    const leaf = newTab();
    await leaf.openFile(f, {{ state: {{ mode: "source", source: false }} }});
    app.workspace.setActiveLeaf(leaf, {{ focus: true }});
    window.__tcLeaf = leaf;
    const cm = leaf.view.editor.cm;
    cm.dispatch({{ selection: {{ anchor: cm.state.doc.length }} }});
    await wait(1500);
    """)


def text():
    return ob.js("return window.__tcLeaf.view.editor.cm.state.doc.toString();")


def body():
    """The checklist part of the note, tabs shown as →."""
    return text().split("\n\n\n", 1)[-1].strip().replace("\t", "→")


def line_el(label):
    return f"""
    const cm = window.__tcLeaf.view.editor.cm;
    const el = [...cm.contentDOM.querySelectorAll(".cm-line")].find(e => e.textContent.trim().endsWith({json.dumps(label)}));
    """


def click_checkbox(label):
    """The item's checkbox: in the list, or (ticked) in the ticked section."""
    ob.js(PRELUDE + f"""
    const cm = window.__tcLeaf.view.editor.cm;
    const line = [...cm.contentDOM.querySelectorAll(".cm-line")].find(e => e.textContent.trim().endsWith({json.dumps(label)}));
    const row = [...cm.contentDOM.querySelectorAll(".fkm-ghost-child")].find(e => e.innerText.trim() === {json.dumps(label)});
    (line?.querySelector("input.task-list-item-checkbox") ?? row.querySelector("input")).click();
    await wait(700);
    cm.dispatch({{ selection: {{ anchor: cm.state.doc.length }} }});
    await wait(300);
    """)


def displayed():
    """What the note shows: its items (→ per level), then "--" and the ticked section
    (✓ ticked, ghosts in brackets)."""
    return ob.js("""const cm = window.__tcLeaf.view.editor.cm;
        const level = l => Number(/fkm-depth-(\\d)/.exec(l.className)?.[1] ?? 0);
        const list = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item')].map(l => '→'.repeat(level(l)) + l.innerText.trim());
        const rows = [...cm.contentDOM.querySelectorAll('.fkm-ghost-item')].map(r => '→'.repeat(r.querySelectorAll('.fkm-indent-step').length)
            + (r.classList.contains('fkm-ghost-parent') ? '(' + r.innerText.trim() + ')' : (r.querySelector('input').checked ? '✓' : '') + r.innerText.trim()));
        return list.join('\\n') + (rows.length ? '\\n--\\n' + rows.join('\\n') : '');""")


def drag(label, dx, target=None, lower=True):
    # Where the grip is once it has settled (the plugin places it a moment after drawing).
    g = None
    for _ in range(20):
        now = ob.js(line_el(label) + """
        const g = el.querySelector(".fkm-grip").getBoundingClientRect();
        return { x: g.left + g.width / 2, y: g.top + g.height / 2 };
        """)
        if now == g:
            break
        g = now
        time.sleep(0.15)
    x, y = g["x"], g["y"]
    ty = y
    if target:
        r = ob.js(line_el(target) + "const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom };")
        ty = r["bottom"] - 3 if lower else r["top"] + 3
    ob.mouse("mouseMoved", x, y, 0)
    ob.mouse("mousePressed", x, y)
    for k in range(1, 11):
        ob.mouse("mouseMoved", x + dx * k / 10, y + (ty - y) * k / 10)
        time.sleep(0.03)
    ob.mouse("mouseReleased", x + dx, ty)
    time.sleep(0.7)


def press_tab_on(label):
    ob.js(PRELUDE + f"""
    const cm = window.__tcLeaf.view.editor.cm;
    const doc = cm.state.doc;
    let n = 1; while (!doc.line(n).text.trim().endsWith({json.dumps(label)})) n++;
    cm.focus();
    cm.dispatch({{ selection: {{ anchor: doc.line(n).to }} }});
    cm.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {{ key: "Tab", code: "Tab", keyCode: 9, bubbles: true, cancelable: true }}));
    await wait(400);
    cm.dispatch({{ selection: {{ anchor: cm.state.doc.length }} }});
    await wait(300);
    """)


def key(name, vk, modifiers=0):
    """A real key press in the focused editor (modifiers: 2 = Ctrl)."""
    code = name if len(name) > 1 else f"Key{name.upper()}"
    for kind in ("rawKeyDown", "keyUp"):
        ob.call("Input.dispatchKeyEvent", type=kind, key=name, code=code, windowsVirtualKeyCode=vk, modifiers=modifiers)
    time.sleep(0.4)


def undo():
    ob.js(PRELUDE + "window.__tcLeaf.view.editor.undo(); await wait(400);")


# A note opened in the pop-up (its editor had it loaded out of sight): how far right of where
# an item's text starts its wrapped lines start (0: right under it).
def popup_wraps():
    return ob.js(PRELUDE + r"""if (!app.vault.getAbstractFileByPath(FOLDER)) await app.vault.createFolder(FOLDER);
        const text = '---\nkeep_title: Wraps\n---\n' + Array.from({ length: 30 }, (_, i) => '- [x] Day ' + i + '\n\t- [x] thing ' + i + '\n').join('')
            + '- [ ] Wed Dec 16th: gym day, full Lean day, let us get all the lean stuff cleared up for now, and some more words to wrap\n'
            + '\t- [ ] Setup remote control within claude within codespaces. Also note that in the manual and more\n';
        const path = FOLDER + '/Wraps.md'; let f = app.vault.getAbstractFileByPath(path);
        if (f) await app.vault.modify(f, text); else f = await app.vault.create(path, text);
        const p = app.plugins.plugins['full-keep-mode'];
        await p.openNoteOnBoard(f); for (let i = 0; i < 100 && !p.openNotes?.size; i++) await wait(50); // (a busy computer takes its time)
        await wait(700); const m = [...p.openNotes].pop(); const cm = m.leaf.view.editor.cm; const out = {};
        for (const word of ['Wed', 'Setup']) {
            const line = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes(word));
            const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode()) && !t.textContent.includes(word));
            const r = document.createRange(); r.setStart(t, t.textContent.indexOf(word)); r.setEnd(t, t.textContent.length);
            const rects = [...r.getClientRects()].filter(x => x.width > 1);
            out[word] = rects.length > 1 ? Math.round(Math.min(...rects.slice(1).map(x => x.left)) - rects[0].left) : 'no wrap';
        }
        m.close(); await wait(400); await app.vault.trash(f, true);
        return out;""")


HEAD = "Test list:\n\n\n"


# ----- board helpers (needs the Keep Bases View plugin) ---------------------------------------

BOARD = f"""filters:
  and:
    - 'file.ext == "md"'
    - file.inFolder("{FOLDER}")
    - file.name.startsWith("Card ")
formulas:
  board_order: 'if(keep_order, keep_order, number(file.ctime))'
views:
  - type: keep-board
    name: Board
    sort:
      - property: keep_pinned
        direction: DESC
      - property: formula.board_order
        direction: DESC
"""


def open_board(cards):
    """Create test cards {name: keep_order} and a board showing only them."""
    notes = {name: f"---\nkeep_order: {order}\n---\nText of {name}\n" for name, order in cards.items()}
    ob.js(PRELUDE + f"""
    if (!app.vault.getAbstractFileByPath(FOLDER)) await app.vault.createFolder(FOLDER);
    for (const [name, text] of Object.entries({json.dumps(notes)})) {{
        const p = FOLDER + "/" + name + ".md";
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.modify(f, text); else await app.vault.create(p, text);
    }}
    const bp = FOLDER + "/board.base";
    let b = app.vault.getAbstractFileByPath(bp);
    if (b) await app.vault.modify(b, {json.dumps(BOARD)}); else b = await app.vault.create(bp, {json.dumps(BOARD)});
    const leaf = newTab();
    await leaf.openFile(b);
    app.workspace.setActiveLeaf(leaf, {{ focus: true }});
    window.__fkmBoard = leaf;
    await wait(2500);
    """)


def card_order():
    """Cards as they appear on screen: top to bottom, then left to right."""
    return ob.js("""return [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card[data-path]')]
                    .map(c => ({ r: c.getBoundingClientRect(), name: c.getAttribute('data-path').split('/').pop().replace('.md', '') }))
                    .sort((a, b) => Math.round(a.r.top / 20) - Math.round(b.r.top / 20) || a.r.left - b.r.left)
                    .map(c => c.name);""")


def press_escape():
    """Real Escape keys until the topmost (test) pop-up is closed. The first one may
    only end editing the title; at most three."""
    before = modal_open()
    for _ in range(3):
        ob.call("Input.dispatchKeyEvent", type="keyDown", key="Escape", code="Escape", windowsVirtualKeyCode=27)
        ob.call("Input.dispatchKeyEvent", type="keyUp", key="Escape", code="Escape", windowsVirtualKeyCode=27)
        time.sleep(0.8)
        if modal_open() < before:
            break
    time.sleep(0.6)


def card_center(name):
    return ob.js(f"""const c = [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card[data-path]')]
                     .find(c => c.getAttribute('data-path').endsWith('/{name}.md'));
                     const r = c.getBoundingClientRect(); return {{ x: r.left + r.width / 2, y: r.top + 20 }};""")


def frontmatter(name):
    return ob.js(f"""const f = app.vault.getAbstractFileByPath(FOLDER_PATH + '/{name}.md');
                     return app.metadataCache.getFileCache(f)?.frontmatter ?? {{}};""".replace("FOLDER_PATH", json.dumps(FOLDER)))


def modal_open():
    return ob.js("return [...document.querySelectorAll('.modal-container .fkm-note-modal')].filter(m => !m.closest('[data-tc-hidden]')).length;")

TALL = """const p = app.plugins.plugins['full-keep-mode']; const board = p.boardOf(window.__fkmBoard); const el = board.boardEl;
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cards = () => [...el.querySelectorAll('.fkm-board-column .fkm-card')]; const drawn = c => c.childElementCount > 0;
    const named = name => cards().find(c => c.dataset.path.endsWith('/' + name + '.md'));
    const top = el.querySelector('.fkm-board-sections'); const place = c => { const q = c.getBoundingClientRect(), o = top.getBoundingClientRect(); return [q.left - o.left, q.top - o.top, q.height].map(n => Math.round(n * 10) / 10).join(' '); };
    const places = () => Object.fromEntries(cards().map(c => [c.dataset.path, place(c)]));
    const moved = (a, b) => Object.keys(a).filter(k => a[k].split(' ').some((n, i) => Math.abs(n - b[k].split(' ')[i]) > 0.6));
    const onScreen = () => cards().filter(c => { const q = c.getBoundingClientRect(); return q.bottom > 0 && q.top < innerHeight; });
    const to = async y => { el.scrollTop = y; await frames(); };
"""


def enter_over_selection_check():
    """Enter with something selected, from every place in a small list to every other: a
    "- [ ]" never gets into an item's text, and what isn't selected stays."""
    open_note("enter over", "- [ ] A")
    got = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; if (window.__tcLeaf.view.file.path !== FOLDER + '/enter over.md') throw new Error('not the test note');
        const enter = (text, a, b) => { cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text }, filter: false }); cm.dispatch({ selection: { anchor: a, head: b } });
            const sel = cm.state.selection.main; if (cm.state.doc.toString() !== text || sel.empty) return null;
            cm.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
            return { text: cm.state.doc.toString(), at: cm.state.selection.main.head, from: sel.from, to: sel.to }; };
        const words = t => t.replace(/^[ \\t]*- \\[.\\] ?/gm, '').replace(/[^A-Za-z]/g, ''); let tried = 0; const wrong = [];
        for (const text of ['- [ ] A\\n\\tQr\\n\\t- [ ] B\\n- [ ] C', '- [ ] \\n\\tQ\\n- [ ] ', '- [ ] A\\n\\tQr\\n- [x] D\\n\\tU\\n- [ ] C'])
            for (let a = 0; a < text.length; a++) for (let b = a + 1; b <= text.length; b++) {
                const r = enter(text, a, b); if (!r) continue; tried++;
                const kept = words(text.slice(0, r.from)) + words(text.slice(r.to));
                if (/\\[.\\].*\\[.?\\]/.test(r.text) || /[^-\\s].*- \\[/.test(r.text) || [...kept].some(c => !r.text.includes(c))) wrong.push([text.slice(0, a) + '<' + text.slice(a, b) + '>' + text.slice(b), r.text]);
            }
        const one = (text, a, b) => { const r = enter(text, a, b); return r.text.slice(0, r.at) + '|' + r.text.slice(r.at); };
        return { tried, wrong: wrong.slice(0, 5), line: one('- [ ] A\\n\\tQr\\n- [ ] B', 8, 12), text: one('- [ ] A\\n\\tQr\\n- [ ] B', 9, 12) };""")
    check("Enter over a selection, from everywhere to everywhere in a list: no \"- [ ]\" gets into the text, nothing else goes",
          got["tried"] > 500 and not got["wrong"] and got["line"] == "- [ ] A\n- [ ] |\n- [ ] B" and got["text"] == "- [ ] A\n- [ ] |B", got)


def linked_notes_check():
    """The notes an open note links to wait ready behind it: a click only has to show them."""
    ob.js(PRELUDE + """const lines = n => Array.from({ length: n }, (_, k) => '- [ ] Item ' + k).join('\\n') + '\\n'; const put = (n, t) => app.vault.create(FOLDER + '/' + n + '.md', t);
        for (let i = 1; i < 13; i++) await put('Linked ' + i, (i === 1 ? '---\\nkeep_color: red\\n---\\n' : '') + 'Text of linked ' + i + '\\n\\n' + lines(80));
        await put('Links', '---\\nkeep_color: blue\\n---\\n[[Linked 1]] [[Linked 2]] [[Nowhere yet]]\\n\\n' + 'filler\\n\\n'.repeat(60) + Array.from({ length: 10 }, (_, i) => '[[Linked ' + (i + 3) + ']]').join(' ') + '\\n'); await wait(1500);""")
    HELP = """const p = app.plugins.plugins['full-keep-mode']; const file = n => app.vault.getAbstractFileByPath(FOLDER + '/' + n + '.md'); const m = () => [...(p.openNotes ?? [])].pop();
        const behind = () => p.popupPool.filter(e => !e.busy && !e.loading && e.leaf.containerEl.parentElement === m()?.contentEl).map(e => e.leaf.view.file.basename).sort(); const until = async (ok, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(60)) if (ok()) return true; return false; };
        const color = () => [...m().modalEl.classList].filter(c => c.startsWith('fkm-color-')).join(); const cm = () => m().leaf.view.editor.cm;"""
    ready = ob.js(PRELUDE + HELP + """const before = p.popupPoolSize(); await p.openNoteOnBoard(file('Links')); const ok = await until(() => ['Linked 1', 'Linked 2'].every(n => behind().includes(n))); await until(() => behind().length >= 8, 4000);
        const w = m().contentEl.querySelector('.fkm-waiting'); const s = getComputedStyle(w); w.querySelector('.cm-content').focus(); const made = !!app.vault.getAbstractFileByPath('Nowhere yet.md') || !!file('Nowhere yet');
        return { ok, most: behind().length, pool: p.popupPool.length <= before, unseen: s.opacity === '0' && s.visibility === 'hidden' && w.inert && !w.contains(document.activeElement), color: color(), made };""")
    check("the notes an open note links to get ready behind it, unseen, no more than a few; its colour stays, no note is made",
          ready == {"ok": True, "most": 8, "pool": True, "unseen": True, "color": "fkm-color-blue", "made": False}, ready)
    went = ob.js(PRELUDE + HELP + """cm().scrollDOM.scrollTop = 500; await wait(200); const at = Math.round(cm().scrollDOM.scrollTop); const editors = p.popupPool.length; let loads = 0; const load = p.loadInto; p.loadInto = function () { loads++; return load.apply(this, arguments); };
        const from = m(); void app.workspace.openLinkText('Linked 1', file('Links').path, false); await new Promise(r => requestAnimationFrame(r)); const now = [m().file.basename, cm().dom.getBoundingClientRect().height > 100, cm().contentDOM.querySelectorAll('.cm-line').length > 5, cm().scrollDOM.scrollTop, color(), loads, m() === from];
        m().close(); await new Promise(r => requestAnimationFrame(r)); const back = [m().file.basename, Math.abs(cm().scrollDOM.scrollTop - at) < 3, color(), loads]; p.loadInto = load; return { now, back };""")
    check("a click on such a link shows the note in the next frame, from its start, without loading; back is the note as it was left",
          went == {"now": ["Linked 1", True, True, 0, "fkm-color-red", 0, True], "back": ["Links", True, "fkm-color-blue", 0]}, went)
    down = ob.js(PRELUDE + HELP + """cm().scrollDOM.scrollTop = 1e6; const ok = await until(() => ['Linked 3', 'Linked 9'].every(n => behind().includes(n))); return { ok, few: behind().length <= 9 };""")
    check("scrolled to other links: their notes get ready", down == {"ok": True, "few": True}, down)
    typing = ob.js(PRELUDE + HELP + """m().closeForGood(); await wait(600); for (const e of [...p.popupPool]) if (/^Linked/.test(e.file?.basename)) { e.leaf.detach(); p.popupPool.splice(p.popupPool.indexOf(e), 1); }
        await p.openNoteOnBoard(file('Links')); cm().focus(); let loads = 0; const load = p.loadInto; p.loadInto = function () { loads++; return load.apply(this, arguments); };
        for (let i = 0; i < 25; i++) { cm().contentDOM.dispatchEvent(new InputEvent('input', { bubbles: true })); await wait(120); } const during = loads; const after = await until(() => loads > 0, 5000); p.loadInto = load; await wait(300); return { during, after };""")
    check("nothing is loaded while someone types, only after a pause", typing == {"during": 0, "after": True}, typing)
    # A window made narrower and wider: the notes behind don't follow each step, they come back after it.
    size = ob.js(PRELUDE + HELP + """const ready = () => ['Linked 1', 'Linked 2'].every(n => behind().includes(n)); const before = await until(ready); const root = app.workspace.rootSplit.containerEl; root.style.marginRight = '90px'; await wait(250); const during = behind().length;
        const after = await until(ready); const w = m().contentEl.querySelector('.fkm-waiting').getBoundingClientRect(), f = m().leaf.containerEl.getBoundingClientRect(); const same = Math.abs(w.width - f.width) + Math.abs(w.height - f.height) < 1; root.style.marginRight = ''; await wait(300); return { before, during, after, same, open: m().file.basename };""")
    check("the pop-up resized: the notes behind it wait until it's done", size == {"before": True, "during": 0, "after": True, "same": True, "open": "Links"}, size)
    # A double click on a link: one step on, and the second click does nothing in the note that came.
    def spot(what):
        return ob.js(PRELUDE + HELP + f"await until(() => m() && !m().modalEl.classList.contains('is-animating')); const r = {what}.getBoundingClientRect(); return [r.left + Math.min(8, r.width / 2), r.top + r.height / 2];")
    def click(at, count):
        for kind in ("mousePressed", "mouseReleased"):
            ob.call("Input.dispatchMouseEvent", type=kind, x=at[0], y=at[1], button="left", clickCount=count)
    twice = {}
    for gap in (0, 0.2):
        ob.js(PRELUDE + HELP + "m().closeForGood(); await wait(500); await p.openNoteOnBoard(file('Links')); await until(() => behind().includes('Linked 2')); return 1;")
        link = spot("m().leaf.containerEl.querySelectorAll('.cm-hmd-internal-link')[1]")
        click(link, 1)
        time.sleep(gap)
        click(link if not gap else spot("m().leaf.containerEl.querySelector('input.task-list-item-checkbox')"), 2)
        twice[f"{gap}"] = ob.js(PRELUDE + HELP + "await wait(900); return [m()?.file.basename, m()?.history.map(f => f.basename).join(), cm().state.doc.toString().includes('[x]'), m()?.boardLeaf.view.getViewType()];")
    check("a double click on a link goes on once, ticks nothing there, and leaves the board alone",
          all(v == ["Linked 2", "Links", False, "bases"] for v in twice.values()), twice)
    # Back while the linked note still loads: this note stays, and nothing comes later.
    stay = ob.js(PRELUDE + HELP + """m().close(); await until(() => m().file.basename === 'Links'); for (const e of [...p.popupPool]) if (!e.busy && e.file?.basename === 'Linked 2') { e.leaf.detach(); p.popupPool.splice(p.popupPool.indexOf(e), 1); }
        const load = p.loadInto; p.loadInto = async function (e, f) { if (f.basename === 'Linked 2') await wait(500); return load.apply(this, arguments); }; await wait(800); void app.workspace.openLinkText('Linked 2', file('Links').path, false); await wait(100); m().close(); await wait(1200); p.loadInto = load;
        return [m()?.file.basename, m()?.leaf.view.file.basename, m()?.history.length, m()?.modalEl.isConnected];""")
    check("back while a linked note still loads stays on this note", stay == ["Links", "Links", 0, True], stay)
    gone = ob.js(PRELUDE + HELP + """await until(() => behind().includes('Linked 2')); await app.vault.trash(file('Linked 2'), true); await wait(500); const open = m().file.basename; await app.fileManager.renameFile(file('Linked 1'), FOLDER + '/Linked one.md'); await wait(900);
        void app.workspace.openLinkText('Linked one', m().file.path, false); await until(() => m().file.basename === 'Linked one'); const renamed = cm().state.doc.toString().includes('Text of linked 1'); m().closeForGood(); await wait(600);
        const marked = document.querySelectorAll('.fkm-waiting').length; const orphans = p.popupPool.filter(e => !e.leaf.containerEl.isConnected).length;
        for (const f of app.vault.getAbstractFileByPath(FOLDER).children.filter(f => /^Link/.test(f.name))) await app.vault.trash(f, true); await wait(1200); return { open, renamed, marked, orphans };""")
    check("a waiting note deleted or renamed does no harm; closed, nothing stays behind", gone == {"open": "Links", "renamed": True, "marked": 0, "orphans": 0}, gone)


def tall_board_check():
    """A board much taller than the screen: only the cards near it are drawn, and nobody notices."""
    made = ob.js(PRELUDE + """const canvas = createEl('canvas'); canvas.width = 300; canvas.height = 200; canvas.getContext('2d').fillRect(0, 0, 300, 200);
        const blob = await new Promise(r => canvas.toBlob(r)); await app.vault.createBinary(FOLDER + '/Tall picture.png', await blob.arrayBuffer());
        for (let i = 10; i < 70; i++) {
            const lines = Array.from({ length: 1 + i * 7 % 17 }, (_, k) => (i % 3 ? '- [' + (k % 4 === 3 ? 'x' : ' ') + '] ' : '') + 'Line ' + k + ' of the tall board' + ' and more'.repeat((i + k) % 6));
            await app.vault.create(FOLDER + '/Card T' + i + '.md', '---\\nkeep_order: ' + (100 - i) + '\\n---\\n' + (i === 40 ? '![[Tall picture.png]]\\n' : '') + lines.join('\\n') + '\\n');
        }
        await wait(2500);""" + TALL + "return cards().length;")
    check("a tall board has a card for every note", made == 63, made)
    first = ob.js(PRELUDE + TALL + """p.uses.clear(); p.saveUses(); await to(0); board.layout(); await frames();
        return { all: cards().length, drawn: cards().filter(drawn).length, blank: onScreen().filter(c => !drawn(c)).length,
            far: cards().filter(c => c.getBoundingClientRect().top > innerHeight + 2500).every(c => !drawn(c)), flat: cards().filter(c => c.offsetHeight < 30).length };""")
    check("…only the ones near the screen are drawn; the others are there, as high as they'll be",
          first["blank"] == 0 and first["flat"] == 0 and first["far"] and 5 < first["drawn"] < first["all"], first)
    trip = ob.js(PRELUDE + TALL + """await to(0); let blank = 0; const slow = async (from, by) => { for (let y = from; by > 0 ? y < el.scrollHeight : y > -400; y += by) { await to(Math.max(0, y)); blank += onScreen().filter(c => !drawn(c)).length; } };
        await slow(0, 400); await wait(600); const down = places(); const height = el.scrollHeight; const topEmpty = !drawn(cards()[0]);
        await slow(el.scrollHeight, -400); const up = places();
        await to(el.scrollHeight * 0.6); blank += onScreen().filter(c => !drawn(c)).length; await to(0); blank += onScreen().filter(c => !drawn(c)).length;
        return { blank, moved: moved(down, up), moved2: moved(up, places()), same: height === el.scrollHeight, topEmpty };""")
    check("scrolling through it, slowly or in one go: no card on screen is ever empty, and none moves",
          trip == {"blank": 0, "moved": [], "moved2": [], "same": True, "topEmpty": True}, trip)
    picture = ob.js(PRELUDE + TALL + """const c = named('Card T40'); c.scrollIntoView({ block: 'center' }); await wait(800); const before = c.offsetHeight; const img = c.querySelector('img');
        const shown = [img?.naturalWidth, Math.round(img?.offsetWidth / img?.offsetHeight * 10) / 10]; await to(0); const empty = !drawn(c); const kept = c.offsetHeight;
        board.renderSoon(); await wait(900); const again = named('Card T40'); const anew = again.offsetHeight; again.scrollIntoView({ block: 'center' }); await frames(); const back = again.offsetHeight; await to(0);
        return { shown, same: [kept, anew, back].map(h => h - before), empty };""")
    check("a card with a picture keeps its height while it isn't drawn, and when the board is drawn anew",
          picture["shown"] == [300, 1.5] and all(abs(d) <= 1 for d in picture["same"]) and picture["empty"], picture)
    size = ob.js(PRELUDE + TALL + """await to(0); const was = cards().map(c => c.offsetHeight); el.style.fontSize = '21px'; await wait(500);
        const far = cards().filter(c => !drawn(c)); const told = new Map(far.map(c => [c, c.getBoundingClientRect().height])); let wrong = 0, blank = 0;
        for (let y = 0; y < el.scrollHeight; y += 400) { await to(y); blank += onScreen().filter(c => !drawn(c)).length; for (const [c, h] of told) if (drawn(c) && Math.abs(c.getBoundingClientRect().height - h) > 0.6 && !c.querySelector('img')) wrong++; }
        el.style.fontSize = ''; await wait(500); await to(0); return { wrong, blank, bigger: far.length, back: cards().map(c => c.offsetHeight).filter((h, i) => Math.abs(h - was[i]) > 1).length };""")
    check("a bigger font: the cards that aren't drawn get their new height too (and the old one back)",
          size["wrong"] == 0 and size["blank"] == 0 and size["bigger"] > 10 and size["back"] == 0, size)
    used = ob.js(PRELUDE + TALL + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card T65.md'); const c = named('Card T65'); const before = drawn(c); c.click(); await wait(1200);
        const note = [...p.openNotes].pop()?.leaf?.view?.file?.basename; [...p.openNotes].forEach(m => m.closeForGood()); await wait(400); await to(300); await to(0);
        const stays = drawn(named('Card T65')); board.renderSoon(); await wait(700); const anew = drawn(named('Card T65')) && !drawn(named('Card T64')); let ready = false;
        for (let i = 0; i < 100 && !ready; i++) { await wait(200); ready = p.popupPool.some(e => e.file === f && !e.loading && e.leaf.view?.file === f); }
        const kept = Object.keys(app.loadLocalStorage('full-keep-mode-uses') ?? {}); await app.fileManager.renameFile(f, FOLDER + '/Card T65 renamed.md'); await wait(900);
        const renamed = [...p.uses.keys()]; const follows = drawn(named('Card T65 renamed')); await app.vault.trash(f, true); await wait(900);
        return { before, note, stays, anew, ready, kept, renamed, follows, gone: p.uses.size, blank: onScreen().filter(c => !drawn(c)).length };""")
    path = FOLDER + "/Card T65"
    check("the notes used most stay drawn and ready to open, however far down the board they are",
          used == {"before": False, "note": "Card T65", "stays": True, "anew": True, "ready": True, "kept": [path + ".md"], "renamed": [path + " renamed.md"], "follows": True, "gone": 0, "blank": 0}, used)
    # Where else a board can be: a hidden tab, a note it's embedded in, a window of its own.
    look = """const look = (root, w = window) => { const all = [...root.querySelectorAll('.fkm-board-column .fkm-card')]; const on = all.filter(c => { const q = c.getBoundingClientRect(); return q.height && q.bottom > 0 && q.top < w.innerHeight; });
        return { all: all.length, on: on.length, blank: on.filter(c => !drawn(c)).length, some: all.some(c => !drawn(c)) }; };"""
    fine = lambda looks: all(l["all"] == 62 and l["blank"] == 0 and l["some"] for l in looks) and any(l["on"] for l in looks)
    hidden = ob.js(PRELUDE + TALL + look + """await to(1700); const l = newTab(); app.workspace.setActiveLeaf(l); await wait(400); await app.vault.append(app.vault.getAbstractFileByPath(FOLDER + '/Card T50.md'), 'Changed while hidden\\n');
        await wait(900); l.detach(); app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await frames(); const first = look(el); await wait(900); const c = named('Card T50'); c.scrollIntoView({ block: 'center' }); await frames();
        return { looks: [first, look(el)], changed: named('Card T50').textContent.includes('Changed while hidden') };""")
    check("a tab shown again has its cards drawn, also what changed meanwhile", fine(hidden["looks"]) and hidden["changed"], hidden)
    inside = ob.js(PRELUDE + TALL + look + """const f = await app.vault.create(FOLDER + '/Tall picture around.md', 'Above\\n\\n'.repeat(5) + '![[' + FOLDER + '/board.base]]\\n\\n' + 'Below\\n\\n'.repeat(5)); const l = newTab();
        await l.openFile(f, { state: { mode: 'preview' } }); app.workspace.setActiveLeaf(l, { focus: true }); await wait(3000); const b = [...l.view.containerEl.querySelectorAll('.fkm-board')].find(e => e.clientWidth); if (!b) return [];
        const scroller = [l.view.containerEl.querySelector('.markdown-preview-view'), b].find(e => e.scrollHeight > e.clientHeight + 500); const looks = [];
        for (const y of [0, 900, 2500, 1e6, 700, 0]) { scroller.scrollTop = y; await frames(); await frames(); looks.push(look(b)); } l.detach(); app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(500); return looks;""")
    check("a board embedded in a note draws the cards the note is scrolled to", inside and fine(inside), inside)
    other = ob.js(PRELUDE + TALL + look + """const l = app.workspace.createLeafBySplit(window.__fkmBoard, 'vertical'); await l.openFile(app.vault.getAbstractFileByPath(FOLDER + '/board.base')); await wait(1500); app.workspace.moveLeafToPopout(l, { size: { width: 700, height: 600 } }); await wait(3000);
        const b = l.view.containerEl.querySelector('.fkm-board'); const w = b.ownerDocument.defaultView; const looks = [look(b, w)]; for (const y of [1500, 4000, 1e6, 0]) { b.scrollTop = y; await wait(250); looks.push(look(b, w)); }
        const own = w !== window; l.detach(); await wait(900); app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); return { own, looks, left: [...p.boards].filter(x => !x.boardEl.isConnected).length };""")
    check("…and one in a window of its own; closed, nothing of it stays", other["own"] and fine(other["looks"]) and other["left"] == 0, other)
    # Dragging a card from the top far down: the board scrolls along, the card arrives there.
    ob.js(PRELUDE + TALL + "await to(0);")
    a = card_center("Card T10")
    box = ob.js("const r = window.__fkmBoard.view.containerEl.querySelector('.fkm-board').getBoundingClientRect(); return { x: r.left, bottom: Math.min(r.bottom, innerHeight) };")
    ob.mouse("mouseMoved", a["x"], a["y"], 0)
    ob.mouse("mousePressed", a["x"], a["y"])
    ob.mouse("mouseMoved", a["x"] + 10, a["y"] + 10)
    far = 0
    for k in range(60):
        ob.mouse("mouseMoved", a["x"] + k % 2, box["bottom"] - 8)
        time.sleep(0.15)
        far = ob.js("return window.__fkmBoard.view.containerEl.querySelector('.fkm-board').scrollTop;")
        if far > 1800:
            break
    ob.mouse("mouseMoved", a["x"], box["bottom"] - 250)
    time.sleep(0.3)
    target = ob.js(TALL + f"return document.elementFromPoint({a['x']}, {box['bottom'] - 250})?.closest('.fkm-card')?.dataset.path ?? null;")
    ghost = ob.js("return document.querySelectorAll('.fkm-drag-ghost').length;")
    ob.mouse("mouseReleased", a["x"], box["bottom"] - 250)
    time.sleep(1.5)
    order = ob.js(PRELUDE + f"""const f = n => app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(n))?.frontmatter?.keep_order;
        return [f(FOLDER + '/Card T10.md'), {json.dumps(target)} && f({json.dumps(target)}), document.querySelectorAll('.fkm-drag-ghost').length];""")
    check("a card dragged from the top far down the board lands there", ghost == 1 and target and far > 1000 and order[2] == 0 and order[0] != 90 and abs(order[0] - order[1]) <= 1, (far, ghost, order))
    left = ob.js(PRELUDE + TALL + """await to(0); for (const f of app.vault.getAbstractFileByPath(FOLDER).children.filter(f => /^(Card T|Tall picture)/.test(f.name))) await app.vault.trash(f, true); await wait(1500); return cards().length;""")
    check("…and the tall board's notes go again", left == 3, left)


def scroll_check():
    open_note("scrolling", "".join(f"Line {i}\n" for i in range(80)) + "\n- [ ] A\n- [ ] B\n- [ ] C\n")
    ob.js(PRELUDE + "window.__tcLeaf.view.editor.cm.scrollDOM.scrollTop = 1e6; await wait(400);")
    before = ob.js(PRELUDE + line_el("B") + "el.scrollIntoView({ block: 'center' }); await wait(400); return cm.scrollDOM.scrollTop;")
    drag("B", 40)
    after = ob.js("return window.__tcLeaf.view.editor.cm.scrollDOM.scrollTop;")
    check("dragging an item keeps the note where it is (no jump to the top)",
          before > 100 and abs(after - before) < 5 and text().endswith("- [ ] A\n\t- [ ] B\n- [ ] C\n"), (before, after, text()[-30:]))


# ----- the tests -----------------------------------------------------------------------------

def main():

    try:
        # Leftovers of an earlier run that couldn't clean up (e.g. Obsidian stopped answering).
        ob.js(PRELUDE + """const old = app.vault.getAbstractFileByPath(FOLDER);
            if (old) { for (const f of [...old.children]) await app.vault.trash(f, true); await app.vault.trash(old, true); }""")
        ob.js("""document.querySelectorAll(".modal-container").forEach(m => { m.dataset.tcHidden = "1"; m.style.visibility = "hidden"; });""")
        info = ob.js("""const p = app.plugins.plugins["full-keep-mode"]; return { loaded: !!p, version: app.plugins.manifests["full-keep-mode"]?.version };""")
        print(f"Full Keep Mode {info['version']}")
        check("plugin is loaded", info["loaded"])

        print("Ticking")
        start = "- [ ] A\n- [ ] B\n\t- [ ] B1\n- [ ] C"
        open_note("ticking", HEAD + start)
        click_checkbox("A")
        check("a ticked item shows below the others, in the ticked section", displayed() == "B\n→B1\nC\n--\n✓A", displayed())
        check("…while the note keeps it in its place (ticking moves nothing)", body() == "- [x] A\n- [ ] B\n→- [ ] B1\n- [ ] C", body())
        section = ob.js("return [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.fkm-ticked-label')].map(e => e.textContent);")
        check("divider shows \"1 ticked item\"", section == ["1 ticked item"], section)
        undo()
        check("one undo restores the list exactly", body() == start.replace("\t", "→"), body())
        click_checkbox("B")
        check("ticking a parent ticks its sub-items, which go along to the ticked section",
              (displayed(), body()) == ("A\nC\n--\n✓B\n→✓B1", "- [ ] A\n- [x] B\n→- [x] B1\n- [ ] C"), (displayed(), body()))
        # Like Keep: ticking and unticking items and sub-items in any order brings back the
        # exact order there was.
        order = "- [ ] A\n- [ ] B\n\t- [ ] B1\n\t- [ ] B2\n- [ ] C\n\t- [ ] C1\n- [ ] D\n- [ ] E"
        open_note("tick order", HEAD + order)
        before = displayed()
        for label in ["B1", "D", "A", "C1", "E", "B2"]:
            click_checkbox(label)
        middle = displayed()
        for label in ["E", "A", "B2", "D", "C1", "B1"]:
            click_checkbox(label)
        check("ticked in some order, the items show in the ticked section in the list's order",
              middle == "B\nC\n--\n✓A\n(B)\n→✓B1\n→✓B2\n(C)\n→✓C1\n✓D\n✓E", middle)
        check("…and unticked in another, every item is back exactly where it was, like Keep",
              (displayed(), body()) == (before, order.replace("\t", "→")), (displayed(), body()))
        # The cursor stays in its item when a tick moves items around (it used to land between
        # a checkbox and its text, where typing broke the item open into brackets).
        open_note("tick cursor", HEAD + "- [ ] A\n- [ ] Bee\n- [ ] Cat")
        def tick_with_cursor(cursor_in, offset, tick):
            return ob.js(PRELUDE + line_el(tick) + f"""
                const d = cm.state.doc.toString(); const at = d.indexOf({json.dumps(cursor_in)}) + {offset};
                cm.focus(); cm.dispatch({{ selection: {{ anchor: at }} }}); await wait(200);
                el.querySelector("input.task-list-item-checkbox").click(); await wait(800);
                const h = cm.state.selection.main.head; const line = cm.state.doc.lineAt(h);
                return {{ line: line.text, column: h - line.from }};""")
        other = tick_with_cursor("Cat", 1, "Bee")
        check("ticking an item leaves the cursor where it was, in another item",
              (other, body()) == ({"line": "- [ ] Cat", "column": 7}, "- [ ] A\n- [x] Bee\n- [ ] Cat"), (other, body()))
        own = tick_with_cursor("Cat", 2, "Cat")
        check("…ticking the item it's in, it goes to the end of the item shown above", own == {"line": "- [ ] A", "column": 7}, (own, body()))
        gap = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; const d = cm.state.doc.toString(); const at = d.indexOf('- [ ] A') + 5;
            cm.dispatch({ changes: { from: at, insert: 'x' }, userEvent: 'input.type' }); await wait(300);
            return cm.state.doc.toString().split('\\n').find(l => l.endsWith('A'));""")
        check("typing between a checkbox and its text goes into the text (the item never breaks open)", gap == "- [ ] xA", gap)

        print("Ghost parents")
        open_note("ghosts", HEAD + "- [ ] P\n\t- [ ] P1\n\t- [ ] P2\n- [ ] Q")
        click_checkbox("P2")
        check("ticked sub-item shows under a ghost parent", displayed() == "P\n→P1\nQ\n--\n(P)\n→✓P2", displayed())
        check("…while the note keeps it under its parent", body() == "- [ ] P\n→- [ ] P1\n→- [x] P2\n- [ ] Q", body())
        ob.js(PRELUDE + """const box = window.__tcLeaf.view.editor.cm.contentDOM.querySelector('.fkm-ghost-child input'); box.click(); await wait(700);""")
        check("unticking it in the ghost section brings it back", body() == "- [ ] P\n→- [ ] P1\n→- [ ] P2\n- [ ] Q", body())

        open_note("deep ghosts", HEAD + "- [ ] P\n\t- [ ] P1\n\t\t- [ ] P11\n\t\t- [ ] P12\n\t- [ ] P2\n\t\t- [ ] P21\n- [ ] Q")
        click_checkbox("P12")
        check("ticked third-level item shows under ghosts of both parents", displayed().split("--\n")[-1] == "(P)\n→(P1)\n→→✓P12", displayed())
        click_checkbox("P2")
        check("ticked second-level item brings its sub-items into the ticked section",
              displayed().split("--\n")[-1] == "(P)\n→(P1)\n→→✓P12\n→✓P2\n→→✓P21", displayed())
        check("…while the note keeps them all in place",
              body() == "- [ ] P\n→- [ ] P1\n→→- [ ] P11\n→→- [x] P12\n→- [x] P2\n→→- [x] P21\n- [ ] Q", body())

        open_note("untick under ticked", HEAD + "- [ ] Q\n- [x] A\n\t- [x] A1\n\t- [x] A2\n\t\t- [x] A21")
        click_checkbox("A21")
        check("unticking a sub-item of a ticked item unticks the items it's under, which come back",
              (displayed(), body()) == ("Q\nA\n→A2\n→→A21\n--\n(A)\n→✓A1", "- [ ] Q\n- [ ] A\n→- [x] A1\n→- [ ] A2\n→→- [ ] A21"), (displayed(), body()))

        # Ticked items in the ticked section can be edited and deleted (the x), like Keep's.
        open_note("ticked rows", HEAD + "- [ ] A\n- [x] Bread\n- [x] Pack\n\t- [x] Camera\n- [ ] C")
        row = lambda label: f"[...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.fkm-ghost-child')].find(r => r.innerText.trim() === {json.dumps(label)})"
        spot = ob.js(f"const r = {row('Bread')}.querySelector('.fkm-ghost-text').getBoundingClientRect(); return {{ x: r.right - 2, y: r.top + r.height / 2 }};")
        ob.mouse("mouseMoved", spot["x"], spot["y"], 0)
        x_shown = ob.js(f"return getComputedStyle({row('Bread')}.querySelector('.fkm-delete')).visibility;")
        ob.mouse("mousePressed", spot["x"], spot["y"])
        ob.mouse("mouseReleased", spot["x"], spot["y"], 0)
        time.sleep(0.4)
        ob.js(f"const t = {row('Bread')}.querySelector('.fkm-ghost-text'); const s = getSelection(); s.selectAllChildren(t); s.collapseToEnd(); return 1;")
        ob.call("Input.insertText", text=" rolls")
        time.sleep(0.6)
        edited = ob.js(f"return {{ focused: document.activeElement === {row('Bread rolls')}?.querySelector('.fkm-ghost-text'), shown: {row('Bread rolls')}?.innerText.trim() ?? null }};")
        check("a ticked item's text can be edited in the ticked section", body() == "- [ ] A\n- [x] Bread rolls\n- [x] Pack\n→- [x] Camera\n- [ ] C" and edited == {"focused": True, "shown": "Bread rolls"}, (body(), edited))
        ob.js("document.activeElement?.blur(); return 1;")
        ob.js(PRELUDE + f"{row('Pack')}.querySelector('.fkm-delete').click(); await wait(600);")
        check("…and deleted with its x (shown on hover), its sub-items too", x_shown == "visible" and body() == "- [ ] A\n- [x] Bread rolls\n- [ ] C", (x_shown, body()))

        print("Drag and drop (real mouse events)")
        open_note("dragging", HEAD + "- [ ] P\n\t- [ ] P1\n\t- [ ] P2\n\t- [x] P3\n- [ ] Q\n\t- [ ] Q1\n- [ ] R")
        drag("P2", -70)
        check("sub-item moved out in place takes the sub-items below it",
              body() == "- [ ] P\n→- [ ] P1\n- [ ] P2\n→- [x] P3\n- [ ] Q\n→- [ ] Q1\n- [ ] R", body())
        drag("P2", +70)
        check("moving it back in makes both sub-items of P again",
              body() == "- [ ] P\n→- [ ] P1\n→- [ ] P2\n→- [x] P3\n- [ ] Q\n→- [ ] Q1\n- [ ] R", body())
        drag("P", 0, target="Q1")
        check("item dropped below another lands after that item's sub-items, with its own",
              body() == "- [ ] Q\n→- [ ] Q1\n- [ ] P\n→- [ ] P1\n→- [ ] P2\n→- [x] P3\n- [ ] R", body())
        undo()
        check("one undo reverts a drag", body().startswith("- [ ] P\n→- [ ] P1"), body())

        print("Indenting (two levels)")
        open_note("indenting", HEAD + "- [ ] A\n\t- [ ] A1\n- [ ] B\n\t- [ ] B1\n- [ ] C")
        before = body()
        press_tab_on("A1")
        check("Tab on an indented item does nothing", body() == before, body())
        press_tab_on("A")
        check("Tab on the first item does nothing", body() == before, body())
        press_tab_on("B")
        check("Tab on an item with sub-items indents both one level (no third level)",
              body() == "- [ ] A\n→- [ ] A1\n→- [ ] B\n→- [ ] B1\n- [ ] C", body())
        drag("C", +140)
        check("dragging far right still indents only one level",
              body() == "- [ ] A\n→- [ ] A1\n→- [ ] B\n→- [ ] B1\n→- [ ] C", body())

        # Dragging an item to the bottom edge scrolls the note, like Keep, also while the
        # pointer rests there; the item lands further down than was visible at first.
        open_note("autoscroll", "".join(f"- [ ] Item {n}\n" for n in range(1, 81)))
        start = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm;
            cm.contentDOM.blur(); cm.scrollDOM.scrollTop = 0; await wait(400);
            const l = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => /(^|\\D)Item 1$/.test(l.textContent.trim()));
            const g = l.querySelector('.fkm-grip').getBoundingClientRect();
            const box = cm.scrollDOM.getBoundingClientRect();
            const visible = [...cm.contentDOM.querySelectorAll('.cm-line')].filter(l => l.getBoundingClientRect().bottom <= box.bottom).length;
            return { x: g.left + g.width / 2, y: g.top + g.height / 2, bottom: Math.min(box.bottom, innerHeight), visible };""")
        ob.mouse("mouseMoved", start["x"], start["y"], 0)
        ob.mouse("mousePressed", start["x"], start["y"])
        edge_y = start["bottom"] - 15
        for k in range(1, 11):
            ob.mouse("mouseMoved", start["x"], start["y"] + (edge_y - start["y"]) * k / 10)
            time.sleep(0.03)
        time.sleep(1.2)  # resting at the edge
        ob.mouse("mouseReleased", start["x"], edge_y, 0)
        time.sleep(0.8)
        after = ob.js("""const cm = window.__tcLeaf.view.editor.cm;
            return { scrolled: cm.scrollDOM.scrollTop, line: cm.state.doc.toString().split('\\n').indexOf('- [ ] Item 1') + 1 };""")
        check("dragging an item to the bottom edge scrolls the note, and it lands further down",
              after["scrolled"] > 200 and after["line"] > start["visible"] + 5, (start, after))

        # The indent button of the phone toolbar runs Obsidian's "Indent list" command.
        open_note("indent button", "- [ ] A\n- [ ] B\n")
        indent_cmd = """const cm = window.__tcLeaf.view.editor.cm; const d = cm.state.doc;
            cm.dispatch({ selection: { anchor: d.line(2).to } });
            app.commands.executeCommandById('editor:indent-list'); await wait(400);"""
        ob.js(PRELUDE + indent_cmd)
        ob.js(PRELUDE + indent_cmd)
        check("the toolbar's indent button follows the same rules (two levels)", text() == "- [ ] A\n\t- [ ] B\n", repr(text()))

        print("Multi-line items")
        long = "word " * 40
        open_note("multiline", HEAD + f"- [ ] First line\n\t\tsecond line\n\t\tthird line {long}\n- [ ] Next {long}")
        xs = ob.js("""
        const cm = window.__tcLeaf.view.editor.cm;
        const firstLetterXs = el => {
            const out = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let t;
            while ((t = w.nextNode())) for (let i = 0; i < t.length; i++) {
                if (!/\\S/.test(t.textContent[i])) continue;
                const g = document.createRange(); g.setStart(t, i); g.setEnd(t, i + 1); const r = g.getBoundingClientRect();
                if (!out.length || r.top > out[out.length - 1].top + 5) out.push({ top: r.top, x: Math.round(r.left) });
            }
            return out.map(o => o.x);
        };
        const els = [...cm.contentDOM.querySelectorAll('.cm-line')];
        const at = t => firstLetterXs(els.find(e => e.textContent.includes(t)));
        return { first: at('First line'), second: at('second line'), third: at('third line'), next: at('Next') };
        """)
        all_x = xs["first"] + xs["second"] + xs["third"] + xs["next"]
        check("extra lines and wrapped lines start under the item's text", len(set(all_x)) == 1, xs)

        # Shift+Enter: a new line inside the item, lined up, no indentation lines, and
        # Backspace at its start joins it back.
        open_note("shift enter", "- [ ] A\n\t- [ ] B\n- [ ] C\n")
        ob.js(PRELUDE + "const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.line(2).to } }); await wait(200);")
        ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, modifiers=8, text="\r", unmodifiedText="\r")
        ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13, modifiers=8)
        time.sleep(0.5)
        empty_line = ob.js(PRELUDE + """await wait(300); const l = [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line')][2];
            const g = l.querySelector('.cm-indent'); return { extra: l.classList.contains('fkm-extra'), guide: g ? getComputedStyle(g, '::before').display : 'none' };""")
        check("Shift+Enter starts a line inside the item, without indentation lines",
              text() == "- [ ] A\n\t- [ ] B\n\t\t\n- [ ] C\n" and empty_line == {"extra": True, "guide": "none"}, (repr(text()), empty_line))
        ob.call("Input.insertText", text="second")
        time.sleep(0.4)
        xs = ob.js(r"""const ls = [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line')];
            const xOf = (l, word) => { const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n;
                while ((n = w.nextNode())) { const i = n.textContent.indexOf(word); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); return Math.round(r.getBoundingClientRect().left); } } return null; };
            return [xOf(ls[1], 'B'), xOf(ls[2], 'second')];""")
        check("…typed text starts right under the item's text", xs[0] is not None and xs[0] == xs[1], xs)
        key("Home", 36)
        key("Backspace", 8)
        check("…and Backspace at its start joins it back to the item", text() == "- [ ] A\n\t- [ ] Bsecond\n- [ ] C\n", repr(text()))

        # An empty line above an item: Delete on it, or Backspace at the item's start,
        # removes the empty line and leaves the item's checkbox alone.
        open_note("empty line above", "\n- [ ] A\n- [ ] B\n")
        ob.js(PRELUDE + "const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: 0 } }); await wait(200);")
        key("Delete", 46)
        check("Delete on an empty line above an item keeps the item's checkbox", text() == "- [ ] A\n- [ ] B\n", repr(text()))
        open_note("empty line above 2", "- [ ] A\n\n- [ ] B\n")
        ob.js(PRELUDE + "const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.line(3).from + 6 } }); await wait(200);")
        key("Backspace", 8)
        check("Backspace at an item's start under an empty line keeps its checkbox", text() == "- [ ] A\n- [ ] B\n", repr(text()))

        # Enter at the end of an item with sub-items: a new first sub-item, like Keep.
        def enter_at_end_of(line_no):
            ob.js(PRELUDE + f"const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({{ selection: {{ anchor: cm.state.doc.line({line_no}).to }} }}); await wait(200);")
            ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r", unmodifiedText="\r")
            ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
            time.sleep(0.4)
            ob.call("Input.insertText", text="New")
            time.sleep(0.4)
            return text()
        open_note("enter parent", "- [ ] A\n\t- [ ] B\n- [ ] C\n")
        after = enter_at_end_of(1)
        check("Enter at the end of an item with sub-items starts a new first sub-item", after == "- [ ] A\n\t- [ ] New\n\t- [ ] B\n- [ ] C\n", repr(after))
        open_note("enter plain", "- [ ] A\n\t- [ ] B\n- [ ] C\n")
        after = enter_at_end_of(3)
        check("…and at the end of one without, a new item as usual", after == "- [ ] A\n\t- [ ] B\n- [ ] C\n- [ ] New\n", repr(after))
        open_note("enter hidden subs", "- [ ] A\n\t- [x] B\n\t\t- [x] B1\n- [ ] C\n")
        after = enter_at_end_of(1)
        check("…but if all its sub-items are in the ticked section, a new item at its level after them",
              after == "- [ ] A\n\t- [x] B\n\t\t- [x] B1\n- [ ] New\n- [ ] C\n", repr(after))
        key("Tab", 9)
        ob.call("Input.insertText", text="X")
        time.sleep(0.4)
        check("…and Tab on it makes it A's first sub-item, with the cursor still in it",
              text() == "- [ ] A\n\t- [ ] NewX\n\t- [x] B\n\t\t- [x] B1\n- [ ] C\n", repr(text()))

        # Enter follows Keep's rules everywhere in a checklist, never Obsidian's list rules.
        enter_notes = iter(range(1, 100))
        def enters(note, at, presses, typed="X", at_start=False):
            open_note(f"enter keys {next(enter_notes)}", note)
            ob.js(PRELUDE + f"""const cm = window.__tcLeaf.view.editor.cm; cm.focus(); const d = cm.state.doc.toString();
                const i = d.indexOf({json.dumps(at)}); cm.dispatch({{ selection: {{ anchor: i + ({0 if at_start else len(at)}) }} }}); await wait(200);""")
            for _ in range(presses):
                ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r", unmodifiedText="\r")
                ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
                time.sleep(0.3)
            if typed:
                ob.call("Input.insertText", text=typed)
                time.sleep(0.3)
            return text()
        got = enters("- [ ] A\n\t- [ ] B\n- [ ] C\n", "A", 3)
        check("Enter three times at the end of an item with sub-items: three new sub-items, nothing moves out or loses its checkbox",
              got == "- [ ] A\n\t- [ ] \n\t- [ ] \n\t- [ ] X\n\t- [ ] B\n- [ ] C\n", repr(got))
        got = enters("- [ ] A\n- [ ] \n- [ ] C\n", "- [ ] \n- [ ] C", 1, at_start=True)
        check("Enter on an empty item: another empty item (no end of the list)", got == "- [ ] A\n- [ ] \n- [ ] X\n- [ ] C\n", repr(got))
        got = enters("- [ ] Apple pie\n- [ ] C\n", "Apple", 1)
        check("Enter in the middle of an item's text splits it", got == "- [ ] Apple\n- [ ] X pie\n- [ ] C\n", repr(got))
        got = enters("- [ ] A\n- [ ] Banana\n", "Banana", 1, at_start=True)
        check("Enter at the start of an item's text: a new empty item above", got == "- [ ] A\n- [ ] \n- [ ] XBanana\n", repr(got))

        # An item's further line without indentation (another app's, or from a line break that
        # wasn't the Enter key): Markdown counts it to the item, and so does everything here.
        got = enters("- [ ] Thu\n\t- [ ] Sign up\nSecond line\n\t- [ ] Check\n", "Second line", 1, at_start=True)
        check("Enter at the start of an item's further line splits the item there: one list, no empty line left (line without indentation)",
              got == "- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] XSecond line\n\t- [ ] Check\n", repr(got))
        got = enters("- [ ] Thu\n\t- [ ] Sign up\n\t\tSecond line\n\t- [ ] Check\n", "Second line", 1, at_start=True)
        check("…and with indentation (Shift+Enter's line)", got == "- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] XSecond line\n\t- [ ] Check\n", repr(got))
        open_note("unindented line", "- [ ] Thu\n\t- [ ] Sign up\nSecond line\n\t- [ ] Check\n")
        ob.js(PRELUDE + "const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.line(2).to } }); await wait(200);")
        key("ArrowRight", 39)
        # Where the browser draws the cursor: at the left edge of what comes right after it.
        caret = ob.js(r"""const sel = getSelection(); const n = sel.anchorNode, o = sel.anchorOffset;
            const left = x => Math.round(x.getBoundingClientRect().left);
            const range = (t, i) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, Math.min(i + 1, t.length)); return r; };
            const after = n.nodeType === 3 ? null : n.childNodes[o];
            const at = n.nodeType === 3 ? left(range(n, o)) : after ? left(after.nodeType === 3 ? range(after, 0) : after) : null;
            const line = [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes('Second line'));
            const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode()) && !t.textContent.includes('Second'));
            return { caret: at, text: left(range(t, t.textContent.indexOf('Second'))) };""")
        check("…Right at the item's end puts the cursor at that line's text, never left of the checkboxes",
              caret["caret"] is not None and abs(caret["caret"] - caret["text"]) <= 1, caret)
        # Line breaks that aren't the Enter key (the phone keyboard's Return right after an
        # autocorrection, dictation): CodeMirror hands them on as typed text.
        def typed_break(note, insert, at):
            open_note(f"typed break {next(enter_notes)}", note)
            ob.js(PRELUDE + f"""const cm = window.__tcLeaf.view.editor.cm; cm.focus(); const i = cm.state.doc.toString().indexOf({json.dumps(at)}) + {len(at)};
                cm.dispatch({{ selection: {{ anchor: i }} }}); await wait(200);
                cm.dispatch({{ changes: {{ from: i, insert: {json.dumps(insert)} }}, selection: {{ anchor: i + {len(insert)} }}, userEvent: 'input.type' }}); await wait(300);""")
            ob.call("Input.insertText", text="X")
            time.sleep(0.3)
            return text()
        got = typed_break("- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] Check\n", "\n", "Sign up")
        check("a line break that isn't the Enter key (phone keyboard, dictation) works like Enter: never a line without indentation",
              got == "- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] X\n\t- [ ] Check\n", repr(got))
        got = typed_break("- [ ] Thu\n\t- [ ] Sign up now\n\t- [ ] Check\n", "\n", "Sign up")
        check("…also in the middle of the text (the item splits)", got == "- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] X now\n\t- [ ] Check\n", repr(got))
        got = typed_break("- [ ] Thu\n\t- [ ] Sign up\n\t- [ ] Check\n", "\nmore text", "Sign up")
        check("…text with line breaks coming into an item: its lines are the item's, lined up with its text",
              got == "- [ ] Thu\n\t- [ ] Sign up\n\t\tmore textX\n\t- [ ] Check\n", repr(got))
        open_note("no-break space", "- [ ] A\n- [ ] B\n- [ ] C\n")
        n = ob.js("return window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line.fkm-item').length;")
        check("an item with a no-break space after its checkbox is an item (Obsidian draws it as one)", n == 3, n)

        # Found by the random testing (monkey.py): what's typed, deleted or ticked around items
        # in the ticked section.
        def then(note, at, do, start=False):
            """The note after something's done with the cursor at (the end of) a text."""
            open_note(f"around {next(enter_notes)}", note)
            ob.js(PRELUDE + f"""const cm = window.__tcLeaf.view.editor.cm; cm.focus(); const d = cm.state.doc.toString();
                cm.dispatch({{ selection: {{ anchor: {f"d.indexOf({json.dumps(at)}) + {0 if start else len(at)}" if at else "d.length"} }} }}); await wait(200);""")
            do()
            time.sleep(0.3)
            return text()
        def types(*pieces):
            def do():
                for piece in pieces:
                    ob.call("Input.insertText", text=piece)
                    time.sleep(0.2)
            return do
        got = then("- [ ] A\n- [x] B\n", "", types("n", "ew"))
        check("typing on the empty line under a list starts a new item (it vanished into the ticked item above)",
              got == "- [ ] A\n- [x] B\n- [ ] new" and displayed() == "A\nnew\n--\n✓B", (repr(got), displayed()))
        got = then("- [x] A\n", "", types("n", "ew"))
        check("…also if every item is ticked", got == "- [x] A\n- [ ] new", repr(got))
        # What's typed in the line above the ticked section stays in it: on Obsidian 1.16 it took
        # the line break after it along - the text below the list came into the item.
        wrong = {}
        for note, at in [("- [x] B\n- [ ] A\n\nText\n", "- [ ] A"), ("- [x] B\n- [ ] A\n", "- [ ] A"), ("- [ ] A\n- [x] B\n\nText\n", "- [ ] A"),
                         ("- [x] B\n- [ ] A\n\tmore\n\nText\n", "\tmore"), ("- [x] B\n- [ ] A\n> [!note] Title\n> text\n", "- [ ] A"),
                         ("- [x] B\n- [ ] A\n\n| a | b |\n| - | - |\n| c | d |\n", "- [ ] A"), ("- [x] B\n- [ ] A\n# Head\n", "- [ ] A")]:
            got = then(note, at, types("n", "ew"))
            sections = ob.js("return [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.fkm-ticked-section')].filter(s => s.offsetHeight > 20).length;")
            if got != note.replace(at, at + "new", 1) or sections != 1:
                wrong[note] = (got, sections)
        check("typing above the ticked section changes nothing below it (text, a callout, a table, a heading), and the section stays", not wrong, wrong)
        got = then("- [x] A\n\n\t- [x] B\n\t- [x] C\n", "- [x] A\n", types("n", "ew"))
        check("…between it and an indented list: that one's items don't become the new item's", got == "- [x] A\n- [ ] new\n\n\t- [x] B\n\t- [x] C\n", repr(got))
        got = then("- [x] A\n\n- [ ] B\n", "- [x] A\n", types("n", "ew"))
        check("…between two lists alike: they become one", got == "- [x] A\n- [ ] new\n- [ ] B\n", repr(got))
        got = then("- [x] A", "", types("n", "ew"))
        check("…and with no line under the list", got == "- [x] A\n- [ ] new", repr(got))
        # What's selected starts or ends in front of an item's text: a triple click (the whole line),
        # Shift+Right at a line's end (the start of the next line), whole lines, the whole note.
        def over(note, start, end, *pieces):
            def do():
                ob.js(PRELUDE + f"""const cm = window.__tcLeaf.view.editor.cm; const d = cm.state.doc.toString(); const a = d.indexOf({json.dumps(start)});
                    cm.dispatch({{ selection: {{ anchor: a, head: {json.dumps(end)} === null ? d.length : d.indexOf({json.dumps(end or "")}, a) }}, userEvent: 'select' }}); await wait(80);""")
                (types(*pieces) if pieces else lambda: key("Backspace", 8))()
            return then(note, "", do)
        three = "- [ ] A\n- [x] B\n- [ ] C\n- [ ] D\n"
        got = [over("- [ ] A\n- [ ] C\n- [ ] D\n", "- [ ] C", "\n", "n", "ew"), over("- [ ] A\n- [ ] C\n- [ ] D\n", "- [ ] C", "\n")]
        check("an item's whole line typed over (or deleted): its checkbox stays",
              got == ["- [ ] A\n- [ ] new\n- [ ] D\n", "- [ ] A\n- [ ] \n- [ ] D\n"], got)
        got = [over("- [ ] A\n- [ ] C\n- [ ] D\n", "\n- [ ] C", "- [ ] C", "n", "ew"), over("- [ ] A\n- [ ] C\n- [ ] D\n", "\n- [ ] C", "- [ ] C")]
        check("the line break between two items typed over (or deleted): one item, no \"- [ ]\" in its text",
              got == ["- [ ] AnewC\n- [ ] D\n", "- [ ] AC\n- [ ] D\n"], got)
        got = [over("- [ ] A\n- [ ] C\n- [ ] D\n", "- [ ] C", "- [ ] D", "n", "ew"), over("- [ ] A\n- [ ] C\n- [ ] D\n", "- [ ] C", "- [ ] D")]
        check("whole lines typed over: an item with what's typed; deleted: gone",
              got == ["- [ ] A\n- [ ] new\n- [ ] D\n", "- [ ] A\n- [ ] D\n"], got)
        got = [over(three, "- [ ] A", "\n- [ ] D", "n", "ew"), over("- [ ] A\n- [ ] C", "- [ ] A", None, "n", "ew"), over("- [ ] A\n- [ ] C", "- [ ] A", None)]
        check("…with a ticked item out of sight in between: it stays; the whole note: all of it",
              got == ["- [ ] new\n- [x] B\n- [ ] D\n", "new", ""], got)
        # (Changed by the browser alone, as a phone's word suggestion can be: it took the line break after it along.)
        got = then("- [ ] A b\n\n- [ ] C\n", "", lambda: ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm;
            cm.dispatch({ selection: { anchor: 7, head: 10 }, userEvent: 'select' }); await wait(80); document.execCommand('insertText', false, 'Q'); await wait(100);"""))
        check("a selection that ends on an empty line, typed over by the browser: the item below stays one", got == "- [ ] AQ\n- [ ] C\n", repr(got))
        got = then("- [x] A", "", lambda: key("Backspace", 8))
        check("…where Backspace doesn't touch the ticked item", got == "- [x] A", repr(got))
        got = then("- [ ] A\n", "", types("-", " plain"))
        check("…but a list of another kind can still be begun there", got == "- [ ] A\n- plain", repr(got))
        got = then("- [ ] A\n- [x] B\n", "A", lambda: key("Delete", 46))
        check("Delete at the end of the last open item leaves the ticked ones below alone", got == "- [ ] A\n- [x] B\n", repr(got))
        joined = "- [ ] AC\n\t- [ ] C1\n- [x] B\n- [ ] D\n"
        got = then("- [ ] A\n- [x] B\n- [ ] C\n\t- [ ] C1\n- [ ] D\n", "A", lambda: key("Delete", 46))
        check("joining an item to one above ticked ones brings its sub-items along (they vanished under the ticked ones)", got == joined, repr(got))
        got = then("- [ ] A\n- [x] B\n- [ ] C\n\t- [ ] C1\n- [ ] D\n", "C\n", lambda: key("Backspace", 8), start=True)
        check("…also with Backspace", got == joined, repr(got))
        got = then("- [ ] A\n\tmore\n- [ ] B\n", "more", lambda: key("Tab", 9, 8))
        check("Shift+Tab on an item's further line leaves it in the item", got == "- [ ] A\n\tmore\n- [ ] B\n", repr(got))
        got = enters("- [ ] A\n\n\tmore\n- [ ] B\n", "more", 1, at_start=True)
        check("Enter at the start of an item's further line after an empty one: still one list", got == "- [ ] A\n- [ ] Xmore\n- [ ] B\n", repr(got))
        for what, note, label, ticked in (("ticking an item with sub-items", "- [ ] A\n\t- [ ] A1\n\t- [x] A2\n- [ ] B\n", "A", "- [x] A\n\t- [x] A1\n\t- [x] A2\n- [ ] B\n"),
                                          ("unticking a sub-item", "- [x] A\n\t- [x] A1\n\t- [x] A2\n- [ ] B\n", "A2", "- [ ] A\n\t- [x] A1\n\t- [ ] A2\n- [ ] B\n")):
            open_note(f"tick undo {label}", note)
            click_checkbox(label)
            after = text()
            undo()
            check(f"{what}: one undo takes all of it back", (after, text()) == (ticked, note), (repr(after), repr(text())))

        # Deleting what's selected takes away what's seen: ticked items in between (out of
        # sight, in the ticked section) stay - they used to go along unseen.
        shop = "- [ ] Milk\n- [x] Eggs\n- [ ] Bread\n- [ ] Butter\n"
        def selected(do):
            open_note(f"selection {next(enter_notes)}", shop)
            ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; cm.focus(); const d = cm.state.doc.toString();
                cm.dispatch({ selection: { anchor: d.indexOf("Milk") + 4, head: d.indexOf("Butter") }, userEvent: "select" }); await wait(300);""")
            out = do()
            time.sleep(0.3)
            return text(), out
        got, _ = selected(lambda: key("Backspace", 8))
        check("deleting a selection across items leaves the ticked item in between as it is",
              got == "- [ ] MilkButter\n- [x] Eggs\n" and displayed() == "MilkButter\n--\n✓Eggs", (repr(got), displayed()))
        undo()
        check("…one undo brings all of it back", text() == shop, repr(text()))
        got, _ = selected(types("X"))
        check("…also typing over it", got == "- [ ] MilkXButter\n- [x] Eggs\n", repr(got))
        got, _ = selected(lambda: key("Enter", 13))
        check("…and Enter", got == "- [ ] Milk\n- [ ] Butter\n- [x] Eggs\n", repr(got))
        got, cut = selected(lambda: ob.js("""const cm = window.__tcLeaf.view.editor.cm; const data = new DataTransfer();
            cm.contentDOM.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }));
            return data.getData("text/plain");"""))
        check("…and Cut, which takes only what's seen (a paste would bring the ticked item twice)",
              (got, cut) == ("- [ ] MilkButter\n- [x] Eggs\n", "\n- [ ] Bread\n- [ ] "), (repr(got), repr(cut)))
        got = then(shop, "Bread", lambda: (key("a", 65, 2), key("Backspace", 8)))
        check("…and select all, then Backspace: the ticked item stays, in the ticked section", got == "\n- [x] Eggs", repr(got))
        enter_over_selection_check()

        # The properties stay the first thing in a note, whole, whatever comes in and when
        # (a new note's title made them come in under the cursor: the text typed next landed
        # in front of them, or was lost).
        def titled(how, delay):
            return ob.js(PRELUDE + f"""const p = app.plugins.plugins['full-keep-mode'];
                await p.newNote(); await wait(1200);
                const m = [...p.openNotes].pop(); const view = m.leaf.view; const cm = view.editor.cm; const file = view.file;
                const el = view.contentEl.querySelector('.fkm-title');
                el.focus(); el.textContent = 'Live title {how}';
                el.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', bubbles: true, cancelable: true }})); el.blur();
                await wait({delay});
                if ({json.dumps(how)} === 'paste') {{
                    const data = new DataTransfer(); data.setData('text/plain', 'One\\nTwo');
                    cm.contentDOM.dispatchEvent(new ClipboardEvent('paste', {{ clipboardData: data, bubbles: true, cancelable: true }}));
                }} else cm.dispatch(cm.state.replaceSelection('Typed'), {{ userEvent: 'input.type' }});
                await wait(2500); m.close(); await wait(600);
                const text = await app.vault.read(file); await app.vault.trash(file, true); return text;""")
        got = titled("type", 0)
        check("a new note's title, then typing right away: all of it under the properties", got == "---\nkeep_title: Live title type\n---\nTyped", repr(got))
        got = titled("paste", 300)
        check("…and pasting a moment later", got == "---\nkeep_title: Live title paste\n---\nOne\nTwo", repr(got))
        open_note("props while typing", "- [ ] A\n")
        got = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const view = window.__tcLeaf.view; const cm = view.editor.cm; cm.focus();
            cm.dispatch({ selection: { anchor: cm.state.doc.line(1).to } }); cm.dispatch(cm.state.replaceSelection('B'), { userEvent: 'input.type' });
            await p.setColor(view.file, 'red'); cm.dispatch(cm.state.replaceSelection('C'), { userEvent: 'input.type' });
            await wait(2500); return { editor: cm.state.doc.toString(), disk: await app.vault.read(view.file) };""")
        check("a colour given while typing: the properties come first, nothing typed is lost",
              got["editor"] == got["disk"] == "---\nkeep_color: red\n---\n- [ ] ABC\n", got)
        got = then("---\nkeep_title: T\n---\nText\n", "Text", lambda: key("Backspace", 8), start=True)
        check("Backspace at the very start of the text leaves the properties whole", got == "---\nkeep_title: T\n---\nText\n", repr(got))
        open_note("text at the start", "---\nkeep_title: T\n---\nText\n")
        got = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm;
            cm.dispatch({ changes: { from: 0, insert: 'Dropped ' }, userEvent: 'input.drop' }); await wait(200); return cm.state.doc.toString();""")
        check("text dropped at the very start goes under the properties", got == "---\nkeep_title: T\n---\nDropped Text\n", repr(got))
        open_note("undo after pin", "- [ ] A\n- [ ] B")
        got = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const view = window.__tcLeaf.view; const cm = view.editor.cm; cm.focus();
            cm.dispatch({ changes: { from: 0, to: 7, insert: '- [ ] A2' }, userEvent: 'input' });
            await p.togglePin(view); await wait(300); const steps = [];
            for (let k = 0; k < 2; k++) { view.editor.undo(); await wait(150); steps.push(cm.state.doc.toString()); }
            return steps;""")
        check("Undo after pinning takes back the pin, then the edit before it - nothing garbled",
              got == ["- [ ] A2\n- [ ] B", "- [ ] A\n- [ ] B"], got)

        # Keep's x: on the item being edited, deletes it with its sub-items; Undo brings it back.
        open_note("delete x", "- [ ] A\n- [ ] B\n\t- [ ] B1\n\t\tmore of B1\n- [ ] C\n")
        x = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; cm.focus();
            const d = cm.state.doc.toString(); cm.dispatch({ selection: { anchor: d.indexOf('B\\n') } }); await wait(300);
            const shown = [...cm.contentDOM.querySelectorAll('.fkm-delete')].filter(e => getComputedStyle(e).visibility === 'visible')
                .map(e => e.closest('.cm-line').textContent.trim());
            const el = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.trim().endsWith('B')).querySelector('.fkm-delete');
            const r = el.getBoundingClientRect(); return { shown, x: r.left + r.width / 2, y: r.top + r.height / 2 };""")
        check("the x shows on the item being edited only", x["shown"] == ["B"], x["shown"])
        ob.mouse("mouseMoved", x["x"], x["y"], 0)
        ob.mouse("mousePressed", x["x"], x["y"])
        ob.mouse("mouseReleased", x["x"], x["y"], 0)
        time.sleep(0.6)
        after = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; const h = cm.state.selection.main.head;
            return { text: cm.state.doc.toString(), at: cm.state.doc.sliceString(h - 1, h), focused: cm.hasFocus };""")
        check("…tapping it deletes the item with its sub-items, the cursor goes to the item above",
              after["text"] == "- [ ] A\n- [ ] C\n" and after["at"] == "A" and after["focused"], after)
        undo()
        check("…and Undo brings it back", text() == "- [ ] A\n- [ ] B\n\t- [ ] B1\n\t\tmore of B1\n- [ ] C\n", repr(text()))

        # A ticked item with a Shift+Enter line: both lines struck through, in the ticked section
        # and (with "Move ticked items down" off) in the list.
        open_note("ticked lines section", "- [ ] A\n- [x] Done\n\tmore of done\n")
        row = ob.js("""const r = window.__tcLeaf.view.editor.cm.contentDOM.querySelector('.fkm-ghost-child .fkm-ghost-text');
            return r ? { text: r.innerText, deco: getComputedStyle(r).textDecorationLine } : null;""")
        check("a ticked item's Shift+Enter lines show with it in the ticked section, struck through",
              row == {"text": "Done\nmore of done", "deco": "line-through"}, row)
        open_note("ticked lines", "- [ ] A\n- [x] Done\n\tmore of done\n", settings={"sinkTicked": False})
        deco = ob.js("""const ls = [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line')];
            const of = t => getComputedStyle(ls.find(l => l.textContent.includes(t))).textDecorationLine;
            const inner = t => { const l = ls.find(l => l.textContent.includes(t)); const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n;
                while ((n = w.nextNode())) if (n.textContent.includes(t)) return getComputedStyle(n.parentElement).textDecorationLine + '|' + of(t); };
            return { first: inner('Done'), extra: of('more of done') };""")
        check("a ticked item's Shift+Enter lines are struck through too", "line-through" in deco["extra"] and "line-through" in deco["first"], deco)
        ob.js("const p = app.plugins.plugins['full-keep-mode']; p.settings.sinkTicked = true; p.refreshEditors(); return 1;")

        # Dragging, like in Keep: the item follows the pointer, the others make room for it where
        # it would land; let go where it was, everything is back in its place.
        open_note("making room", "- [ ] A\n- [ ] B\n\tmore of B\n- [ ] C\n- [ ] D\n")
        tops = """const cm = window.__tcLeaf.view.editor.cm; const lines = [...cm.contentDOM.querySelectorAll('.cm-line')].filter(l => l.textContent.trim());
            const picture = document.querySelector('.fkm-lines-picture.is-lifted');
            return { tops: lines.map(l => Math.round(l.getBoundingClientRect().top)), height: Math.round(lines[0].getBoundingClientRect().height),
                picture: picture && [picture.textContent.trim(), Math.round(picture.getBoundingClientRect().top)], pictures: document.querySelectorAll('.fkm-lines-picture').length,
                moving: cm.contentDOM.getAnimations({ subtree: true }).length };"""
        rest = ob.js(tops)
        g = ob.js(line_el("A") + "const r = el.querySelector('.fkm-grip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };")
        tgt = ob.js(line_el("C") + "const r = el.getBoundingClientRect(); return { y: r.top + 4 };")
        ob.mouse("mouseMoved", g["x"], g["y"], 0)
        ob.mouse("mousePressed", g["x"], g["y"])
        for k in range(1, 9):
            ob.mouse("mouseMoved", g["x"], g["y"] + (tgt["y"] - g["y"]) * k / 8)
            time.sleep(0.03)
        time.sleep(0.4)
        held = ob.js(tops)
        ob.mouse("mouseMoved", g["x"], g["y"])
        ob.mouse("mouseReleased", g["x"], g["y"], 0)
        time.sleep(0.6)
        back = ob.js(tops)
        shift = [b - a for a, b in zip(rest["tops"], held["tops"])]
        check("dragging an item: the ones it passes make room, exactly as much as it takes (their further lines too)",
              len(shift) == 5 and all(abs(s + rest["height"]) <= 1 for s in shift[1:3]) and shift[3:] == [0, 0], (rest, held))
        check("…and it follows the pointer", held["picture"] is not None and held["picture"][0] == "A"
              and abs(held["picture"][1] - rest["tops"][0] - (tgt["y"] - g["y"])) <= 2, (held, g, tgt))
        check("…let go where it was: nothing has changed, and nothing of it is left on screen",
              back["tops"] == rest["tops"] and back["pictures"] == back["moving"] == 0 and text() == "- [ ] A\n- [ ] B\n\tmore of B\n- [ ] C\n- [ ] D\n", back)

        # Dropped on the last item's lower half, with the ticked section right below it: under it.
        open_note("onto the last", "- [x] X\n- [ ] A\n- [ ] B\n- [ ] C\n\nText\n")
        drag("A", 0, "C")
        check("an item dropped on the lower half of the last one lands below it (with ticked items under the list, too)",
              text() == "- [x] X\n- [ ] B\n- [ ] C\n- [ ] A\n\nText\n", repr(text()))
        # A heading as an item's text lines up with the other items' texts.
        open_note("heading in an item", "- [ ] hello\n- [ ] # hello\n")
        lefts = ob.js("""return [...window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.cm-line.fkm-item .fkm-gap')].map(g => g.getBoundingClientRect().right);""")
        check("a heading in an item starts where the other items' texts do", len(lefts) == 2 and abs(lefts[0] - lefts[1]) < 0.6, lefts)

        # Items pasted at the start of an item's further line begin right there (they left an empty
        # line behind, which ended the list where the line wasn't indented).
        got = []
        for case, start_text, cursor_at in (("loose", "- [ ] A\nloose\n", 8), ("indented", "- [ ] A\n\tmore\n- [ ] B\n", 9), ("empty", "- [ ] A\n\t\n- [ ] B\n", 9), ("inside", "- [ ] A\n\tmore\n", 11)):
            open_note(f"paste at a further line {case}", start_text)
            got.append(ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: AT } }); await wait(60);
                const data = new DataTransfer(); data.setData('text/plain', '- [ ] P1\\n- [ ] P2'); cm.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); await wait(150);
                return cm.state.doc.toString();""".replace("AT", str(cursor_at))))
        check("items pasted at the start of an item's further line leave no empty line behind",
              got == ["- [ ] A\n- [ ] P1\n- [ ] P2loose\n", "- [ ] A\n- [ ] P1\n- [ ] P2more\n- [ ] B\n", "- [ ] A\n- [ ] P1\n- [ ] P2\n- [ ] B\n", "- [ ] A\n\tmo\n- [ ] P1\n- [ ] P2re\n"], got)

        # A long ticked section draws only the rows near the screen (hundreds drawn at once held a
        # phone up for a second and more whenever it came into sight), wherever it's scrolled to.
        long_note = "- [ ] Open\n" + "".join(f"- [x] Done {i}" + (" and quite a few more words, so that it goes on in a second line, or on a narrow screen in a third or a fourth one" if i % 7 == 0 else "") + "\n"
                                            + (f"\t- [x] Sub {i}\n" if i % 5 == 0 else "") for i in range(500)) + "\nText below\n"
        open_note("long section", long_note)
        seen = PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; const el = cm.scrollDOM; const frames = async () => { for (let i = 0; i < 4; i++) await new Promise(r => requestAnimationFrame(r)); };
            const see = () => { const s = cm.contentDOM.querySelector('.fkm-ticked-section'); if (!s) return null; const box = el.getBoundingClientRect(); const rows = [...s.querySelectorAll('.fkm-ghost-item')];
                const at = r => r.getBoundingClientRect(); const here = rows.filter(r => at(r).bottom > box.top + 2 && at(r).top < box.bottom - 2);
                const right = rows.every(r => cm.state.doc.line(r.fkmRow.line).text.endsWith('] ' + r.querySelector('.fkm-ghost-text').textContent));
                const empty = [...s.querySelectorAll('.fkm-room-above, .fkm-room-below')].some(r => at(r).bottom > box.top + 2 && at(r).top < box.bottom - 2);
                return { drawn: rows.length, right, empty, first: here[0]?.fkmRow.line, y: here[0] && Math.round(at(here[0]).top) }; };
            """
        got = ob.js(seen + """const out = [see()]; for (const part of [0.5, 0.9, 0.2]) { el.scrollTop = el.scrollHeight * part; await frames(); out.push(see()); }
            const before = see(); el.scrollTop -= 200; await frames(); const row = [...cm.contentDOM.querySelectorAll('.fkm-ghost-item')].find(r => r.fkmRow.line === before.first); out.push(Math.round(row.getBoundingClientRect().top) - before.y);
            const mid = [...cm.contentDOM.querySelectorAll('.fkm-ghost-child')].find(r => r.getBoundingClientRect().top > el.getBoundingClientRect().top + 100); const line = mid.fkmRow.line; const y = el.scrollTop;
            mid.querySelector('.fkm-delete').click(); await wait(600); out.push(cm.state.doc.lines, line > 50, Math.abs(el.scrollTop - y) <= 1, see()); return out;""")
        places = [got[0], got[1], got[2], got[3], got[8]]
        check("a long ticked section: only the rows near the screen are drawn (not all 600), the right ones, no empty place, wherever it's scrolled to",
              all(p and p["drawn"] < 200 and p["right"] and not p["empty"] for p in places), got)
        check("…scrolling up in it moves the rows by just as much", abs(got[4] - 200) <= 2, got[4])
        check("…deleting a row in the middle of it: gone, and the note stays where it's scrolled to", got[5] == long_note.count("\n") + 1 - 1 and got[6] and got[7], got[5:8])
        # (The pop-up's editor is kept, hidden, and shown again: at the top, without any scrolling.)
        got = ob.js(PRELUDE + """const P = app.plugins.plugins['full-keep-mode']; const path = 'Full Keep Mode tests/Long section opened twice.md';
            const f = app.vault.getFileByPath(path) ?? await app.vault.create(path, NOTE); const shut = async () => { [...P.openNotes].forEach(m => m.closeForGood()); await wait(700); };
            const see = () => { const el = [...document.querySelectorAll('.fkm-note-modal .cm-scroller')].find(e => e.offsetHeight); const s = el?.querySelector('.fkm-ticked-section'); if (!s) return null; const box = el.getBoundingClientRect();
                return [...s.querySelectorAll('.fkm-room-above, .fkm-room-below')].some(r => { const q = r.getBoundingClientRect(); return q.bottom > box.top + 2 && q.top < box.bottom - 2; }) ? 'empty' : 'drawn'; };
            try { await P.openNoteOnBoard(f); await wait(1500); const el = [...document.querySelectorAll('.fkm-note-modal .cm-scroller')].find(e => e.offsetHeight); el.scrollTop = el.scrollHeight * 0.5; await wait(400); const down = see(); await shut();
                const seen = new Set(); let on = true; const look = () => { const x = see(); if (x) seen.add(x); if (on) requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = look; c.port2.postMessage(0); }); }; look();
                await P.openNoteOnBoard(f); await wait(1200); on = false; return [down, ...seen]; }
            finally { await shut(); await app.fileManager.trashFile(f); }""".replace("NOTE", json.dumps(long_note)))
        check("…opened again after scrolling down in it: drawn from the first frame on", got == ["drawn", "drawn"], got)

        # Ticking is seen: the item fades, the others glide; then everything stands still.
        open_note("movement", "- [ ] A\n- [ ] B\n\t- [ ] B1\n- [x] Done\n- [ ] C\n")
        moved = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; const out = [];
            const state = () => [cm.contentDOM.getAnimations({ subtree: true }).length > 0, document.querySelectorAll('.fkm-lines-picture').length];
            const item = t => [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item, .fkm-ghost-child')].find(l => l.textContent.trim() === t);
            const own = cm.contentDOM.querySelector('.fkm-ticked-section');
            for (const [t, sel] of [['B', 'input'], ['A', 'input'], ['A', 'input'], ['C', '.fkm-delete']]) { item(t).querySelector(sel).click(); out.push(state()); await wait(550); out.push(state()); }
            return { out, text: cm.state.doc.toString(), same: own === cm.contentDOM.querySelector('.fkm-ticked-section'),
                rows: [...cm.contentDOM.querySelectorAll('.fkm-ghost-child')].map(r => [r.fkmRow.line, r.innerText.trim()]) };""")
        check("ticking, unticking and deleting move the items on screen, and leave nothing behind",
              moved["out"] == [[True, 2], [False, 0], [True, 1], [False, 0], [True, 1], [False, 0], [True, 1], [False, 0]]
              and moved["text"] == "- [ ] A\n- [x] B\n\t- [x] B1\n- [x] Done\n", moved)
        check("…the ticked section is brought up to date, not drawn anew, each row still its item's",
              moved["same"] and moved["rows"] == [[2, "B"], [3, "B1"], [4, "Done"]], moved)
        # A key right after a tick, with the items still on their way: it goes by their places, not
        # by where they're seen just then (Down went past a line).
        open_note("moving", "- [ ] A\n- [ ] B\n- [ ] C\n- [ ] D\n- [ ] E\n- [x] X\n\nText\n")
        keys = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; cm.focus(); const at = t => cm.state.doc.toString().indexOf('] ' + t) + 3; const out = [];
            const item = t => [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item, .fkm-ghost-child')].find(l => l.textContent.trim() === t);
            const press = (key, keyCode) => cm.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true, cancelable: true }));
            const line = () => cm.state.doc.lineAt(cm.state.selection.main.head).text.slice(-1);
            for (const [tick, from, key, code] of [['A', 'C', 'ArrowDown', 40], ['A', 'D', 'ArrowUp', 38], ['B', 'D', 'ArrowDown', 40], ['B', 'E', 'ArrowUp', 38]]) {
                cm.dispatch({ selection: { anchor: at(from) } }); await wait(300); item(tick).querySelector('input').click(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                press(key, code); out.push(line()); await wait(400); }
            return out;""")
        check("a key pressed while the items are still moving takes the cursor to the right line", keys == ["D", "C", "E", "D"], keys)
        level = ob.js("""const mid = e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
            const l = window.__tcLeaf.view.editor.cm.contentDOM.querySelector('.cm-line.fkm-item'); const box = mid(l.querySelector('input'));
            return [mid(l.querySelector('.fkm-grip')) - box, mid(l.querySelector('.fkm-delete')) - box];""")
        check("the handle and the x are level with the checkbox (within half a pixel)", all(abs(d) <= 0.51 for d in level), level)

        # Keep's "Delete ticked items", in the note's menu: ticked items and sub-items go, with
        # their lines; an unticked item under a ticked one stays. Undo brings them back, with
        # what has been typed since.
        mixed = "---\nkeep_title: Mixed\n---\nText\n- [ ] A\n\t- [x] A1\n\t\tits line\n\t- [ ] A2\n- [x] B\n\t- [ ] B1 open\n\t\tits line\n- [ ] C\n\n```\n- [x] code\n```\n"
        open_note("delete ticked", mixed)
        menu = PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const view = window.__tcLeaf.view;
            const pick = async show => { show(); await wait(300); const el = [...document.querySelectorAll('.menu .menu-item')].find(i => i.textContent.trim() === 'Delete ticked items');
                if (el) el.click(); else document.querySelectorAll('.menu').forEach(m => m.remove()); await wait(900); return !!el; };
            const undo = async () => { [...document.querySelectorAll('.notice a')].filter(a => a.textContent === 'Undo').at(-1)?.click(); await wait(700); };
            const at = new MouseEvent('click', { clientX: 200, clientY: 200 });
            """
        got = ob.js(menu + """const cm = view.editor.cm; const c = cm.state.doc.toString().indexOf('- [ ] C') + 7; cm.dispatch({ selection: { anchor: c } });
            const out = { shown: await pick(() => p.showNoteMenu(view, at)), text: cm.state.doc.toString(), left: cm.state.doc.sliceString(0, cm.state.selection.main.head).endsWith('- [ ] C') };
            out.none = await pick(() => p.showNoteMenu(view, at));
            cm.dispatch({ changes: { from: cm.state.selection.main.head, insert: '!' }, userEvent: 'input.type' }); await undo(); out.back = cm.state.doc.toString(); return out;""")
        check("\"Delete ticked items\" deletes ticked items and sub-items only (code, and what's open under a ticked item, stay)",
              got["shown"] and got["text"] == "---\nkeep_title: Mixed\n---\nText\n- [ ] A\n\t- [ ] A2\n- [ ] B1 open\n\tits line\n- [ ] C\n\n```\n- [x] code\n```\n", got)
        check("…the cursor stays at its place, and without ticked items the menu doesn't have it", got["left"] and not got["none"], got)
        check("…Undo brings them back, with what was typed since", got["back"] == mixed.replace("- [ ] C\n", "- [ ] C!\n"), got["back"])
        got = ob.js(menu + f"""const file = view.file; await view.save(); await app.vault.modify(file, {json.dumps(mixed)}); await wait(600); window.__tcLeaf.detach(); await wait(600);
            const out = {{ shown: await pick(() => p.showCardMenu(file, at)), text: await app.vault.read(file) }}; await undo(); out.back = await app.vault.read(file); return out;""")
        check("…also from a card, with the note closed, and undone", got["shown"] and "[x] B" not in got["text"] and "- [ ] B1 open" in got["text"] and got["back"] == mixed, got)

        # A tab that showed a coloured note, showing the board then: the board isn't in that colour.
        open_note("coloured", "---\nkeep_color: red\n---\nText\n")
        got = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const leaf = window.__tcLeaf; const bg = () => getComputedStyle(leaf.view.containerEl).backgroundColor;
            const out = { note: bg() }; await leaf.openFile(await p.findBoardFile()); await wait(1200);
            out.board = bg(); out.left = !!leaf.containerEl.closest('.fkm-note-colored') || !!leaf.view.containerEl.closest('.fkm-note-colored'); out.is = !!leaf.view.containerEl.querySelector('.fkm-board'); leaf.detach(); await wait(300); return out;""")
        check("a board in the tab that showed a coloured note doesn't take its colour",
              got["is"] and got["note"] in ("rgb(242, 139, 130)", "rgb(92, 43, 41)") and got["board"] != got["note"] and not got["left"], got)

        # The note's properties: no text to type in. Enter at the very start of the note,
        # Backspace there, or a cursor put in front of them changes nothing up there.
        open_note("properties closed", "---\nkeep_color: blue\n---\n- [ ] A\n")
        prop = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; cm.focus();
            cm.dispatch({ selection: { anchor: 0 } }); await wait(200);
            return cm.state.selection.main.head === cm.state.doc.toString().indexOf('- [ ] A') || cm.state.doc.sliceString(cm.state.selection.main.head - 1, cm.state.selection.main.head + 1);""")
        key("Home", 36)
        ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r", unmodifiedText="\r")
        ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
        time.sleep(0.3)
        key("Backspace", 8)
        key("Backspace", 8)
        after = text()
        check("the note's properties can't be typed into (Enter or Backspace at the start, a cursor put in front)",
              after.startswith("---\nkeep_color: blue\n---\n") and prop is not False, repr(after))

        print("Keep-style editing")
        open_note("editing", "---\ntags:\n  - Shopping\nkeep_created: 2024-11-10T02:44:02\n---\n- [ ] Alpha\n- [ ] Beta\n→- [x] Gamma\n".replace("→", "\t"))
        boxes = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm; const d = cm.state.doc;
            const out = [];
            for (const sel of [{ anchor: d.line(7).from }, { anchor: d.line(6).from + 3, head: d.line(8).to }]) {
                cm.dispatch({ selection: sel }); await wait(250);
                out.push([...cm.contentDOM.querySelectorAll('.cm-line.HyperMD-task-line')].map(l => l.querySelectorAll('input').length));
            }
            return out;""")
        check("checkboxes stay checkboxes under the cursor and a selection (no raw \"- [ ]\")",
              boxes == [[1, 1], [1, 1]], boxes)  # (the ticked Gamma is in the ticked section)
        where = ob.js("""const cm = window.__tcLeaf.view.editor.cm; const l = cm.state.doc.line(7);
            cm.dispatch({ selection: { anchor: l.from + 1 } }); return cm.state.selection.main.head - l.from;""")
        check("the cursor can't go into \"- [ ]\": it goes to the item's text", where == 6, where)
        ob.js("const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.line(7).from + 6 } });")
        key("ArrowLeft", 37)
        pos = ob.js("const cm = window.__tcLeaf.view.editor.cm; const h = cm.state.selection.main.head; const l = cm.state.doc.lineAt(h); return [l.number, h - l.from];")
        check("Left at the start of an item goes to the end of the item above", pos == [6, 11], pos)
        ob.js("const cm = window.__tcLeaf.view.editor.cm; cm.dispatch({ selection: { anchor: cm.state.doc.line(7).from + 6 } });")
        key("Backspace", 8)
        check("Backspace at the start of an item joins it to the item above", text().endswith("- [ ] AlphaBeta\n\t- [x] Gamma\n"), repr(text()))
        undo()
        ob.js("const cm = window.__tcLeaf.view.editor.cm; cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.line(6).to } });")
        key("Delete", 46)
        check("Delete at the end of an item joins the next item's text", text().endswith("- [ ] AlphaBeta\n\t- [x] Gamma\n"), repr(text()))
        undo()
        key("a", 65, 2)
        sel = ob.js("const cm = window.__tcLeaf.view.editor.cm; const s = cm.state.selection.main; return cm.state.sliceDoc(s.from, s.to);")
        check("Ctrl+A selects the note's text, not its properties", sel == "- [ ] Alpha\n- [ ] Beta\n\t- [x] Gamma\n", repr(sel))
        foot = ob.js("""const el = window.__tcLeaf.view.contentEl;
            const mc = el.querySelector('.metadata-container');
            return { props: mc ? getComputedStyle(mc).display : 'none', footer: el.querySelector('.fkm-note-footer')?.innerText ?? null,
                     created: el.querySelector('.fkm-edited')?.getAttribute('aria-label') };""")
        check("properties are hidden; labels and \"Edited\" are shown below the note",
              foot["props"] == "none" and foot["footer"] and foot["footer"].startswith("Shopping") and "Edited" in foot["footer"]
              and foot["created"] == "Created 10 Nov 2024".replace("Nov", ob.js("return moment('2024-11-10').format('MMM');")), foot)
        ob.js(PRELUDE + """window.__tcLeaf.view.contentEl.querySelector('.fkm-label-add').click(); await wait(400);
            const input = document.querySelector('.fkm-label-modal .fkm-label-input');
            input.value = 'Errands'; input.dispatchEvent(new Event('input'));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(800);""")
        ob.js(PRELUDE + "document.querySelector('.fkm-label-modal .modal-header-button, .fkm-label-modal .modal-close-button')?.click(); await wait(400);")
        check("the label button below the note adds a new label", frontmatter("editing").get("tags") == ["Shopping", "Errands"], frontmatter("editing"))
        bars = ob.js(PRELUDE + """const bar = window.__tcLeaf.view.containerEl.querySelector('.fkm-bottom-bar');
            const buttons = [...bar.querySelectorAll('.fkm-bottom-button')].map(b => b.getAttribute('aria-label'));
            bar.querySelector('[aria-label="Add"]').click(); await wait(300);
            const add = [...document.querySelectorAll('.menu .menu-item')].map(i => i.innerText.trim());
            document.querySelector('.menu')?.remove();
            bar.querySelector('[aria-label="More"]').click(); await wait(300);
            const more = [...document.querySelectorAll('.menu .menu-item')].map(i => i.innerText.trim());
            document.querySelector('.menu')?.remove();
            return { buttons, add, more };""")
        check("Keep's bottom bar (phones): +, colour, undo, redo, ⋮ with Keep's menus",
              bars["buttons"] == ["Add", "Colour", "Undo", "Redo", "More"] and bars["add"][0] == "Hide checkboxes"
              and bars["more"][:3] == ["Delete", "Make a copy", "Labels"], bars)
        open_note("grips", "- [ ] Parent\n\t- [ ] Child\n")
        grips = ob.js(PRELUDE + """const cm = window.__tcLeaf.view.editor.cm;
            cm.dispatch({ selection: { anchor: cm.state.doc.length } }); await wait(400);
            const lines = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-task')];
            const mid = el => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
            const parent = lines.find(l => l.classList.contains('fkm-depth-0'));
            const child = lines.find(l => l.classList.contains('fkm-depth-1'));
            if (!parent || !child) return [...cm.contentDOM.querySelectorAll('.cm-line')].map(l => l.className + ' | ' + l.textContent).join(' // ');
            return Math.round(mid(child.querySelector('.fkm-grip')) - mid(parent.querySelector('input'))) || 0; /* no -0: it cannot be sent back */""")
        check("like Keep, a sub-item's grip is right below its parent's checkbox", isinstance(grips, (int, float)) and abs(grips) <= 2, repr(grips))

        # Dragging must not scroll the note (on phones it jumped to the top).
        if ob.js("return document.visibilityState === 'hidden';"):
            print("  skipped: the scrolling check (the Obsidian window is hidden)")
        else:
            scroll_check()

        open_note("plain", "Milk\nBread\n")
        ob.js(PRELUDE + "await app.plugins.plugins['full-keep-mode'].setCheckboxes(window.__tcLeaf.view.file, true); await wait(500);")
        on = text()
        ob.js(PRELUDE + "await app.plugins.plugins['full-keep-mode'].setCheckboxes(window.__tcLeaf.view.file, false); await wait(500);")
        check("\"Show checkboxes\" turns lines into a checklist, \"Hide checkboxes\" back",
              on == "- [ ] Milk\n- [ ] Bread\n" and text() == "Milk\nBread\n", (on, text()))

        # A Keep title the file name can't hold ("A/B" is saved as "AB").
        open_note("AB list", "---\nkeep_title: A/B list\n---\n- [ ] One\n")
        shown = ob.js(PRELUDE + """await wait(500); const el = window.__tcLeaf.view.contentEl;
            return { title: el.querySelector('.fkm-title')?.textContent ?? null,
                     inline: getComputedStyle(el.querySelector('.inline-title:not(.fkm-title)')).display };""")
        check("an imported note shows its Keep title (\"A/B list\"), not the file name", shown == {"title": "A/B list", "inline": "none"}, shown)
        renamed = ob.js(PRELUDE + """const el = window.__tcLeaf.view.contentEl.querySelector('.fkm-title');
            el.focus(); el.textContent = 'C/D list'; el.blur(); await wait(1200);
            const f = window.__tcLeaf.view.file;
            return { file: f.basename, title: app.metadataCache.getFileCache(f)?.frontmatter?.keep_title };""")
        check("editing the title updates keep_title and renames the note", renamed == {"file": "CD list", "title": "C/D list"}, renamed)
        # Renamed while another device still had changes of it that hadn't synced, a note comes
        # back there under its former name (Obsidian Sync keeps it): those changes are added to
        # the note, and the copy goes - no second note (as with "Nov 2026").
        healed = ob.js(PRELUDE + r"""const p = app.plugins.plugins['full-keep-mode']; const a = app.vault.adapter;
            const f = await app.vault.create(FOLDER + '/Heal old.md', '- [ ] milk\n- [ ] bread\n- [ ] butter\n- [ ] eggs\n- [ ] see [[Heal linked old]]\n'); await wait(300);
            const l = await app.vault.create(FOLDER + '/Heal linked old.md', '- [ ] a\n- [ ] b\n- [ ] c\n'); await wait(300);
            await p.setTitle(l, 'Heal linked new'); await wait(1500);
            await p.setTitle(f, 'Heal new'); await wait(800);
            const renamed = f.path;
            // The other device's copy (bread ticked, butter deleted, jam added; the other note's old name),
            // written the way Obsidian Sync does: with the note's creation time.
            await a.write(FOLDER + '/Heal old.md', '- [ ] milk\n- [x] bread\n- [ ] jam\n- [ ] eggs\n- [ ] see [[Heal linked old]]\n', { ctime: f.stat.ctime, mtime: Date.now() });
            for (let i = 0; i < 60 && await a.exists(FOLDER + '/Heal old.md'); i++) await wait(200);
            await wait(500);
            const back = await a.exists(FOLDER + '/Heal old.md');
            const text = await app.vault.read(app.vault.getAbstractFileByPath(renamed));
            // Changed here too since the rename (tea added): everything of both.
            const g = await app.vault.create(FOLDER + '/Heal both old.md', '- [ ] milk\n- [ ] bread\n- [ ] butter\n- [ ] eggs\n'); await wait(300);
            await p.setTitle(g, 'Heal both new'); await wait(800);
            await app.vault.process(g, t => t + '- [ ] tea\n'); await wait(300);
            await a.write(FOLDER + '/Heal both old.md', '- [ ] milk\n- [x] bread\n- [ ] jam\n- [ ] eggs\n', { ctime: g.stat.ctime, mtime: Date.now() });
            for (let i = 0; i < 60 && await a.exists(FOLDER + '/Heal both old.md'); i++) await wait(200);
            await wait(500);
            const backBoth = await a.exists(FOLDER + '/Heal both old.md');
            const textBoth = await app.vault.read(g);
            for (const x of [l, g]) if (app.vault.getAbstractFileByPath(x.path)) await app.vault.trash(x, true);
            // A new note given the former name, like the last one (made now): left alone.
            await a.write(FOLDER + '/Heal old.md', '- [ ] milk\n- [ ] bread\n- [ ] butter\n- [ ] eggs\n', { ctime: Date.now(), mtime: Date.now() }); await wait(5000);
            const keptNew = await a.exists(FOLDER + '/Heal old.md');
            // A new note's first title, then the next new note ("Untitled" again, the same list, even with the
            // same creation time - Windows gives a new file under a name just freed the old one's): left alone.
            const u = await app.vault.create(FOLDER + '/Untitled 77.md', '- [ ] milk\n- [ ] bread\n- [ ] butter\n'); await wait(300);
            await p.setTitle(u, 'Heal shop'); await wait(800);
            await a.write(FOLDER + '/Untitled 77.md', '- [ ] milk\n- [ ] bread\n- [ ] butter\n', { ctime: u.stat.ctime, mtime: Date.now() }); await wait(5000);
            const keptUntitled = await a.exists(FOLDER + '/Untitled 77.md');
            for (const path of [renamed, FOLDER + '/Heal old.md', u.path, FOLDER + '/Untitled 77.md']) { const x = app.vault.getAbstractFileByPath(path); if (x) await app.vault.trash(x, true); }
            return { renamed, back, text, backBoth, textBoth, keptNew, keptUntitled };""")
        check("a note coming back under its former name from another device: it gets those changes (a line deleted there stays deleted, links lead to renamed notes), no second note",
              healed["renamed"] == f"{FOLDER}/Heal new.md" and not healed["back"]
              and healed["text"] == "---\nkeep_title: Heal new\n---\n- [ ] milk\n- [x] bread\n- [ ] jam\n- [ ] eggs\n- [ ] see [[Heal linked new]]\n", healed)
        check("…changed on both devices: everything of both, no second note",
              not healed["backBoth"] and healed["textBoth"] == "---\nkeep_title: Heal both new\n---\n- [ ] milk\n- [x] bread\n- [ ] butter\n- [ ] jam\n- [ ] eggs\n- [ ] tea\n", healed)
        check("…a new note given the former name is left as it is", healed["keptNew"], healed)
        check("…and the next new note, \"Untitled\" again, too", healed["keptUntitled"], healed)

        # A title changed some other way (here: on a device whose version doesn't rename, brought by the
        # sync; in the properties): the file's name follows, links too, and no title is lost.
        long_title = "A title much longer than any file name can be, so that its name has to be cut somewhere: here or there"
        follow = ob.js(PRELUDE + r"""const p = app.plugins.plugins['full-keep-mode']; const a = app.vault.adapter; const F2 = FOLDER;
            const make = (name, text) => app.vault.create(F2 + '/' + name + '.md', text);
            const until = async (ok, ms = 5000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await ok()) return true; await wait(100); } return false; };
            const usual = p.followAfter; p.followAfter = 1200;
            try {
                const plain = await make('Follow old', 'Some text\nand more\n'); // (no title of its own yet, like the "Contacts" note)
                const prop = await make('Follow prop', '---\nkeep_title: Follow prop\n---\nText\n');
                const long = await make('Follow long', '---\nkeep_title: Follow long\n---\nText\n');
                const same = await make('Follow 11 59', '---\nkeep_title: "Follow 11:59"\n---\nText\n');
                const apart = await make('Follow apart', '---\nkeep_title: Something else\n---\nText\n'); // (never matched, title not changed)
                const half = await make('Follow half', '---\nkeep_title: Follow half\n---\nline one\nline two\nline three\n');
                const link = await make('Follow link', '[[Follow old]]\n'); await wait(1500);
                await a.write(plain.path, "---\nkeep_title: Follow (don't remember)\n---\nSome text\nand more\n");
                await app.fileManager.processFrontMatter(prop, fm => { fm.keep_title = 'Follow p'; }); await wait(500);
                const early = prop.basename; // (still being typed)
                await app.fileManager.processFrontMatter(prop, fm => { fm.keep_title = 'Follow prop new'; });
                await app.fileManager.processFrontMatter(long, fm => { fm.keep_title = """ + json.dumps(long_title) + r"""; });
                await app.fileManager.processFrontMatter(same, fm => { fm.keep_title = 'Follow 11:59!'; });
                await app.vault.process(apart, t => t + 'More text\n');
                // Renamed on another device: the new name is there, the former one not yet gone.
                const moved = '---\nkeep_title: Follow half new\n---\nline one\nline two\nline three\n';
                await a.write(F2 + '/Follow half new.md', moved, { ctime: half.stat.ctime, mtime: Date.now() });
                await a.write(half.path, moved, { ctime: half.stat.ctime, mtime: Date.now() });
                await until(() => plain.basename !== 'Follow old' && prop.basename !== 'Follow prop' && long.basename !== 'Follow long');
                await wait(2000);
                // Still being written in (on the other device): not yet. Obsidian closed meanwhile: after the start.
                const busy = await make('Follow busy', 'Text\n'); await wait(700);
                await a.write(busy.path, '---\nkeep_title: Follow quiet\n---\nText\n');
                let typing = '';
                for (let i = 0; i < 4; i++) { await wait(700); await app.vault.process(busy, t => t + 'more\n'); typing = busy.basename; }
                p.followTimers.forEach(timer => clearTimeout(timer)); p.followTimers.clear(); // (closed...)
                await wait(1600);
                const closed = busy.basename;
                p.resumeFollows(); // (...and started again)
                await until(() => busy.basename !== 'Follow busy');
                await wait(300);
                const out = { typing, closed, quiet: busy.basename, left: app.loadLocalStorage('full-keep-mode-names-to-follow'),
                    plain: plain.basename, link: (await app.vault.read(link)).trim(), early, prop: prop.basename,
                    long: long.basename === p.nameFor(p.titleOf(long)) && long.basename.length > 40, longTitle: p.titleOf(long),
                    same: same.basename, apart: apart.basename, half: half.basename,
                    halves: app.vault.getMarkdownFiles().filter(f => f.basename.startsWith('Follow half')).map(f => f.basename).sort() };
                return out;
            } finally {
                p.followAfter = usual;
                for (const f of app.vault.getMarkdownFiles()) if (f.path.startsWith(F2 + '/Follow ')) await app.vault.trash(f, true);
            }""")
        check("a title changed on a device that doesn't rename: the file's name follows here, and links to it",
              follow["plain"] == "Follow (don't remember)" and follow["link"] == "[[Follow (don't remember)]]", follow)
        check("…changed in the properties: too, once it's typed", follow["early"] == "Follow prop" and follow["prop"] == "Follow prop new", follow)
        check("…a title longer than a file name: the name is cut, the title stays whole", follow["long"] and follow["longTitle"] == long_title, follow)
        check("…not when the name says the same already, nor when the title didn't change", follow["same"] == "Follow 11 59" and follow["apart"] == "Follow apart", follow)
        check("…nor when another device's rename is only half here: no second note", follow["half"] == "Follow half" and follow["halves"] == ["Follow half", "Follow half new"], follow)

        check("…not while the note is still being written in; and after a restart if Obsidian was closed before",
              [follow["typing"], follow["closed"], follow["quiet"], follow["left"]] == ["Follow busy", "Follow busy", "Follow quiet", None], follow)

        print("Import from Google Keep")
        export = {
            "format": "full-keep-mode-export", "version": 1,
            "notes": [
                {"id": "a", "serverId": "srvA", "type": "list", "title": "Packing", "text": "", "order": 300,
                 "items": [
                     {"text": "Parent", "checked": False, "children": [
                         {"text": "Child 1", "checked": False, "children": [{"text": "Grandchild", "checked": False, "children": []}]},
                         {"text": "Child 2", "checked": True, "children": []}]},
                     {"text": "Done", "checked": True, "children": []},
                     {"text": "Two lines\nsecond line", "checked": False, "children": []}],
                 "color": "CERULEAN", "pinned": True, "archived": False, "trashed": False,
                 "labels": ["Book club"], "created": "2024-11-10T02:44:02.000Z", "edited": "2024-11-11T03:05:16.000Z",
                 "links": [], "media": []},
                {"id": "b", "type": "note", "title": "Links", "text": "See https://keep.google.com/u/0/#NOTE/srvA please",
                 "items": [], "order": 200, "color": "GRAY", "pinned": False, "archived": True, "trashed": False,
                 "labels": [], "created": None, "edited": None, "links": [], "media": []},
                {"id": "c", "type": "note", "title": "", "text": "Buy milk\nand bread", "items": [], "order": 100,
                 "color": "DEFAULT", "pinned": False, "archived": False, "trashed": False, "labels": [],
                 "created": None, "edited": None, "links": [], "media": []},
                {"id": "d", "type": "note", "title": "Old", "text": "gone", "items": [], "order": 50, "color": "DEFAULT",
                 "pinned": False, "archived": False, "trashed": True, "labels": [], "created": None, "edited": None,
                 "links": [], "media": []},
            ]}
        imported = ob.js(PRELUDE + f"""
            const p = app.plugins.plugins['full-keep-mode'];
            const json = {json.dumps(json.dumps(export))};
            const importedBefore = p.settings.importedAt;
            const r = await p.importKeep({{ files: [{{ path: 'keep-export/notes.json', name: 'notes.json', text: async () => json, bytes: async () => new ArrayBuffer(0) }}] }}, FOLDER + '/import');
            await wait(1500);
            const read = n => app.vault.read(app.vault.getAbstractFileByPath(FOLDER + '/import/' + n + '.md'));
            const fm = n => app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(FOLDER + '/import/' + n + '.md'))?.frontmatter ?? {{}};
            return {{ r, packing: await read('Packing'), links: await read('Links'), milk: await read('Buy milk'),
                      packingFm: fm('Packing'), linksFm: fm('Links'),
                      packingMtime: app.vault.getAbstractFileByPath(FOLDER + '/import/Packing.md').stat.mtime,
                      importedAt: await (async () => {{ const t = p.settings.importedAt; p.settings.importedAt = importedBefore; await p.saveSharedSettings(); return t; }})(),
                      milkTitle: p.titleOf(app.vault.getAbstractFileByPath(FOLDER + '/import/Buy milk.md')) }};""")
        r = imported["r"]
        check("all notes come in (Keep's trash is left out)", r["imported"] == 3 and r["skipped"] == 1, r)
        check("…and the import time is kept (for asking for a star a week later)", abs(imported["importedAt"] - time.time() * 1000) < 120000, imported["importedAt"])
        packing = imported["packing"].split("---\n")[-1]
        check("checklists keep Keep's order (ticked items too), sub-items and ticks (two levels, like Keep)",
              packing == "- [ ] Parent\n\t- [ ] Child 1\n\t- [ ] Grandchild\n\t- [x] Child 2\n- [x] Done\n- [ ] Two lines\n\tsecond line\n", repr(packing))
        fm = imported["packingFm"]
        check("the board order, pin, colour, labels and dates come along",
              fm.get("keep_order") == 300 and fm.get("keep_pinned") is True and fm.get("keep_color") == "cerulean"
              and fm.get("tags") == ["Book-club"] and fm.get("keep_created") == "2024-11-10T02:44:02", fm)
        check("…and the note's last edit is Keep's", imported["packingMtime"] == 1731294316000, imported["packingMtime"])
        check("archived and grey notes too", imported["linksFm"].get("keep_archived") is True and imported["linksFm"].get("keep_color") == "gray", imported["linksFm"])
        check("links to other Keep notes become Obsidian links", "See [[Packing]] please" in imported["links"], imported["links"])
        check("an untitled Keep note shows no title", imported["milkTitle"] == "" and "Buy milk" in imported["milk"], imported)
        takeout = {"title": "Old style", "textContent": "From an older Takeout", "isTrashed": False, "isPinned": False, "isArchived": False,
                   "color": "DEFAULT", "userEditedTimestampUsec": 1700000000000000, "attachments": [{"filePath": "pic.jpg", "mimetype": "image/jpeg"}]}
        old = ob.js(PRELUDE + f"""
            const p = app.plugins.plugins['full-keep-mode'];
            const json = {json.dumps(json.dumps(takeout))};
            const importedBefore = p.settings.importedAt;
            const r = await p.importKeep({{ files: [
                {{ path: 'Keep/Old style.json', name: 'Old style.json', text: async () => json, bytes: async () => new ArrayBuffer(0) }},
                {{ path: 'Keep/pic.jpeg', name: 'pic.jpeg', text: async () => '', bytes: async () => new Uint8Array([255, 216, 255, 217]).buffer }}] }}, FOLDER + '/takeout');
            p.settings.importedAt = importedBefore; await p.saveSharedSettings(); await wait(800);
            const f = app.vault.getAbstractFileByPath(FOLDER + '/takeout/Old style.md');
            const embeds = f ? (await app.vault.read(f)).includes('![[') : null;
            // The image went where the vault keeps attachments (maybe outside the test folder): it goes too.
            for (const img of app.vault.getFiles().filter(x => /^pic( \\d+)?\\.jpe?g$/.test(x.name) && x.stat.size === 4)) await app.vault.trash(img, true);
            return {{ imported: r.imported, files: r.files, missing: r.missingFiles, embeds }};""")
        check("Takeout: older exports too, and images Takeout names .jpeg where the note says .jpg",
              old == {"imported": 1, "files": 1, "missing": 0, "embeds": True}, old)

        # Nothing of a Keep note gets lost on the way in (both happened in an earlier migration,
        # by other means): a title longer than a file name can be stays whole as the note's
        # title; a last line of hashtags (a Lean command) is text, no label.
        long_title = ("Universal AI (AIXI) Community Hub / BookClub Zoom: https://turing-uk.zoom.us/j/5141752978 or "
                      "https://example.org/a-much-longer-link-that-goes-on and on, so that no file name could ever hold all of it ✓")
        whole = {"format": "full-keep-mode-export", "version": 1, "notes": [
            {"id": "L", "type": "note", "title": long_title, "text": "Hub", "items": [], "order": 2, "color": "DEFAULT", "pinned": False,
             "archived": False, "trashed": False, "labels": [], "created": None, "edited": None, "links": [], "media": []},
            {"id": "P", "type": "note", "title": "Proof Commands", "text": "run\n#eval\n#print", "items": [], "order": 1, "color": "DEFAULT",
             "pinned": False, "archived": True, "trashed": False, "labels": [], "created": None, "edited": None, "links": [], "media": []}]}
        got = ob.js(PRELUDE + f"""
            const p = app.plugins.plugins['full-keep-mode'];
            const json = {json.dumps(json.dumps(whole))};
            const importedBefore = p.settings.importedAt;
            await p.importKeep({{ files: [{{ path: 'keep-export/notes.json', name: 'notes.json', text: async () => json, bytes: async () => new ArrayBuffer(0) }}] }}, FOLDER + '/whole');
            p.settings.importedAt = importedBefore; await p.saveSharedSettings(); await wait(1500);
            const out = [];
            for (const f of app.vault.getMarkdownFiles().filter(f => f.path.startsWith(FOLDER + '/whole/')))
                out.push({{ name: f.basename, title: p.titleOf(f), labels: p.labelsOf(f), text: await app.vault.read(f) }});
            return out;""")
        long = next((f for f in got if f["title"].startswith("Universal")), {})
        check("a Keep title too long for a file name stays whole as the note's title (only the name is cut short)",
              long.get("title") == long_title and 0 < len(long.get("name", "")) <= 80, long)
        lean = next((f for f in got if f["name"] == "Proof Commands"), {})
        check("a Keep note ending in a hashtag (#print) keeps it as text: no label Keep didn't have",
              lean.get("labels") == [], lean)
        check("…and the line is still there (written \\#print: shown as #print, read as no tag)", lean.get("text", "").endswith("\\#eval\n\\#print\n"), lean)
        open_note("Untitled 98", "text\n")
        got = ob.js(PRELUDE + f"""const p = app.plugins.plugins['full-keep-mode']; const view = window.__tcLeaf.view;
            await p.setTitle(view.file, {json.dumps(long_title)}); await wait(800);
            return {{ name: view.file.basename, title: p.titleOf(view.file) }};""")
        check("a new note's long first title stays whole; the name it gets is cut to fit every system (phones, Windows)",
              got["title"] == long_title and 0 < len(got["name"]) <= 80 and got["name"].startswith("Universal AI"), got)

        # A link shows the note it leads to by its title: a new title doesn't rename the file, so
        # the link still names the file ("Trip next year" read where the note was now
        # "Trip, late this year").
        got = ob.js(PRELUDE + r"""if (!app.vault.getAbstractFileByPath(FOLDER)) await app.vault.createFolder(FOLDER);
            const p = app.plugins.plugins['full-keep-mode'];
            const target = await app.vault.create(FOLDER + '/Old name.md', '---\nkeep_title: New title\n---\nThe target\n');
            const linker = await app.vault.create(FOLDER + '/Linker.md', 'See [[Old name]] here and `[[Old name]]` in code\nBy title: [[New title]]\n\n- [ ] item [[Old name]]\n- [x] done [[Old name]]\n');
            await wait(800);
            const leaf = newTab(); await leaf.openFile(linker, { state: { mode: 'source' } }); await wait(800);
            const cm = leaf.view.editor.cm; cm.dispatch({ selection: { anchor: cm.state.doc.length } }); await wait(400);
            const lines = [...cm.contentDOM.querySelectorAll('.cm-line')].map(l => l.textContent);
            const ticked = [...cm.contentDOM.querySelectorAll('.fkm-ticked-text')].map(e => e.textContent);
            cm.dispatch({ selection: { anchor: cm.state.doc.toString().indexOf('Old name') + 2 } }); await wait(300);
            const editing = [...cm.contentDOM.querySelectorAll('.cm-line')][0].textContent;
            cm.dispatch({ selection: { anchor: cm.state.doc.length } }); await wait(300);
            const before = new Set(); app.workspace.iterateAllLeaves(l => { if (l.view?.file) before.add(l.view.file.path); });
            cm.contentDOM.querySelector('.fkm-link-title').click(); await wait(1500);
            const openedNote = [...(p.openNotes ?? [])].pop()?.leaf?.view?.file?.path ?? app.workspace.getMostRecentLeaf()?.view?.file?.path;
            [...(p.openNotes ?? [])].forEach(m => m.close()); await wait(300);
            const byTitle = p.noteForLink('New title', linker.path)?.path ?? null;
            await leaf.setViewState({ type: 'markdown', state: { file: linker.path, mode: 'preview' } });
            for (let i = 0; i < 40 && leaf.view.containerEl.querySelectorAll('a.internal-link').length < 2; i++) await wait(100);
            const reading = [...leaf.view.containerEl.querySelectorAll('a.internal-link')].map(a => a.textContent);
            leaf.detach();
            await p.openNoteOnBoard(target); await wait(1200); [...(p.openNotes ?? [])].forEach(m => m.close()); await wait(300);
            const board = [...p.boards][0];
            const card = board ? (await board.preview(linker)).items.map(i => i.text) : null;
            for (const f of [target, linker]) await app.vault.trash(f, true);
            return { lines, ticked, editing, openedNote, byTitle, reading, card };""")
        check("a link shows its note's title, not the file name it was written with (code stays as written)",
              got["lines"][0] == "See New title here and [[Old name]] in code" and any("item New title" in l for l in got["lines"]), got)
        check("…also in the ticked items", got["ticked"] == ["done New title"], got["ticked"])
        check("…written as it is while the cursor is in it", "[[Old name]]" in got["editing"] or "Old name" in got["editing"], got["editing"])
        check("…a click opens the note", got["openedNote"] == f"{FOLDER}/Old name.md", got["openedNote"])
        check("…a link written with the title leads to the note (not to a new, empty one)", got["byTitle"] == f"{FOLDER}/Old name.md", got["byTitle"])
        check("…and reading view shows the title too", got["reading"][:2] == ["New title", "New title"], got["reading"])
        check("…and the note's card on the board", got["card"] is not None and any("New title" in (t or "") for t in got["card"]) and not any("Old name" in (t or "") for t in got["card"]), got["card"])

        # One name for a note - its title. A new title keeps the file's name (no second copy after
        # a sync), so the file's name must not show anywhere as a second title: the pop-up's bar
        # above the note showed "Inbox / Trip next year" over "Trip, late this year".
        got = ob.js(PRELUDE + r"""if (!app.vault.getAbstractFileByPath(FOLDER)) await app.vault.createFolder(FOLDER);
            const p = app.plugins.plugins['full-keep-mode'];
            const f = await app.vault.create(FOLDER + '/File name 2027.md', '---\nkeep_title: Title late 2026\n---\nSome text\n');
            await wait(600);
            const visible = root => [...root.querySelectorAll('*')].filter(e => e.offsetParent !== null && ![...e.children].some(c => c.offsetParent !== null) && e.textContent.trim()).map(e => e.textContent.trim()).join(' | ');
            await p.openNoteOnBoard(f); await wait(1500);
            const m = [...p.openNotes].pop(); const popup = visible(m.modalEl); m.close(); await wait(400);
            const leaf = newTab(); await leaf.openFile(f); await wait(800);
            const tab = { header: visible(leaf.view.containerEl.querySelector('.view-header')), strip: leaf.tabHeaderInnerTitleEl?.textContent ?? null };
            leaf.detach();
            p.showReminder(f, moment(), false); await wait(300);
            const notice = [...document.querySelectorAll('.notice')].map(n => n.textContent).find(t => t.includes('2027') || t.includes('2026')) ?? '';
            document.querySelectorAll('.notice').forEach(n => { if (n.textContent.includes('2026') || n.textContent.includes('2027')) n.remove(); });
            await app.vault.trash(f, true);
            return { popup, tab, notice };""")
        check("a note shows one name, its title: not its file's name above it in the pop-up",
              "File name 2027" not in got["popup"] and "Title late 2026" in got["popup"], got["popup"])
        check("…nor in its tab", "File name 2027" not in got["tab"]["header"] and got["tab"]["strip"] == "Title late 2026", got["tab"])
        check("…nor in its reminder", "Title late 2026" in got["notice"] and "File name 2027" not in got["notice"], got["notice"])

        # Corners the random testers found (all older than 2.5.37).
        got = then("Some text first\n\n- [ ] w1 item\n", "Some text first\n", lambda: (key("Delete", 46), undo(), ob.js(PRELUDE + "window.__tcLeaf.view.editor.redo(); await wait(300);")), start=False)
        head = ob.js("const cm = window.__tcLeaf.view.editor.cm; const h = cm.state.selection.main.head; return cm.state.doc.sliceString(h, h + 4);")
        check("Undo and Redo never leave the cursor in front of an item's text", got == "Some text first\n- [ ] w1 item\n" and head == "w1 i", (repr(got), head))
        got = then("- [ ] Some text after\n\n\tQ\n", "Some text after\n", types("X"))
        check("typed on an empty line of an item, the text is the item's (lined up, not a stray line)", got == "- [ ] Some text after\n\tX\n\tQ\n", repr(got))
        got = then("- [ ] \nQ\n- [x] done\n- [ ] more\n", "Q", lambda: key("Backspace", 8))
        check("a line of an item emptied with Backspace doesn't split the list in two", got == "- [ ] \n\t\n- [x] done\n- [ ] more\n", repr(got))
        got = then("- [ ] w2\n- [x] w4\n- P1\n- P2\n", "- P1", types("Q"), start=True)
        check("text typed right under a list never vanishes into a ticked item out of sight", got == "- [ ] w2\n- [x] w4\n\nQ- P1\n- P2\n", repr(got))
        open_note("Code look", "- [ ] w5 item\nloose line\n\tone tab\n\t\n\tafter empty\n\t- [ ] sub after empty\n- [ ]  two spaces then a rather long item text that wraps onto a second line on the screen for sure, and more words to be very sure\n")
        xs = ob.js(PRELUDE + r"""await wait(500); const cm = window.__tcLeaf.view.editor.cm; cm.dispatch({ selection: { anchor: 0 } }); await wait(400);
            const at = (word, wrapped) => { const line = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes(word));
                const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode()) && !t.textContent.includes(word));
                const r = document.createRange(); r.setStart(t, t.textContent.indexOf(word)); r.setEnd(wrapped ? line : t, wrapped ? line.childNodes.length : t.textContent.indexOf(word) + 1);
                const rects = [...r.getClientRects()].filter(x => x.width > 1); return wrapped ? Math.round(Math.min(...rects.slice(1).map(x => x.left))) - Math.round(rects[0].left) : Math.round(rects[0].left); };
            const font = word => getComputedStyle([...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes(word)).querySelector('.cm-hmd-indented-code') ?? document.body).fontFamily === getComputedStyle(cm.contentDOM).fontFamily;
            return { item: at('w5'), loose: at('loose'), tab: at('one tab'), after: at('after empty'), sub: at('sub after') - at('w5'), font: font('after empty') && font('sub after'), twoSpaces: at('two spaces', true) };""")
        check("lines after an empty line in an item are text, lined up (Obsidian drew them as code)",
              xs["item"] == xs["loose"] == xs["tab"] == xs["after"] and xs["font"], xs)
        check("…and a text starting with two spaces wraps under its first letter", xs["twoSpaces"] == 0, xs)

        # Keep's actions on a note are in every menu of it ("Make a copy" was only on phones).
        open_note("Copy me", "---\nkeep_title: Copy me\n---\n- [ ] one\n")
        got = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const view = window.__tcLeaf.view; const f = view.file;
            const items = () => { const t = [...document.querySelectorAll('.menu .menu-item-title')].map(e => e.textContent); document.querySelectorAll('.menu').forEach(x => x.remove()); return t; };
            p.showCardMenu(f, new MouseEvent('contextmenu', { clientX: 200, clientY: 200 })); await wait(200); const card = items();
            [...view.containerEl.querySelectorAll('.view-actions > *')].pop().click(); await wait(300); const open = items();
            p.showNoteMenu(view, new MouseEvent('click', { clientX: 200, clientY: 200 })); await wait(200); const phone = items();
            p.showCardMenu(f, new MouseEvent('contextmenu', { clientX: 200, clientY: 200 })); await wait(200);
            [...document.querySelectorAll('.menu .menu-item')].find(e => e.textContent.includes('Make a copy')).click(); await wait(800);
            const copy = app.vault.getAbstractFileByPath(FOLDER + '/Copy me copy.md');
            return { card, open, phone, copy: copy ? await app.vault.read(copy) : null };""")
        check("\"Make a copy\" is in every menu of a note: its card's, the open note's ⋮ (computer), the phone's ⋮",
              all("Make a copy" in got[k] and "Labels" in got[k] for k in ("card", "open", "phone")), got)
        check("…and makes a copy of it", got["copy"] == "---\nkeep_title: Copy me\n---\n- [ ] one\n", got["copy"])

        # A note opened in the pop-up is drawn right from the start: the pop-up's editor had it
        # loaded out of sight, measured nothing there, and the wrapped lines of the first item
        # shown went to the edge (its first items ticked, out of sight).
        got = popup_wraps()
        check("a note opened in the pop-up: wrapped lines start under the item's text right away (also when the items above are ticked)",
              got == {"Wed": 0, "Setup": 0}, got)

        # Every imported note can be found by a link, whatever its Keep title: no spaces at the
        # start or end of a name, nothing links read as their own syntax (# ^ | [ ]), accented
        # letters stored one way, no two notes with names that only differ in those.
        titles = [" Leading space", "Trailing space ", "C# notes", "[draft] plan", "a|b choice", "x^2 maths",
                  "Same", "Same ", "L\u00f6sung", "Lo\u0308sung", "  "]
        keep = [{"id": f"t{i}", "serverId": f"srvT{i}", "type": "note", "title": title, "text": "" if title.strip() else "  hello there",
                 "items": [], "order": 100 - i, "color": "DEFAULT", "pinned": False, "archived": False, "trashed": False, "labels": [],
                 "created": None, "edited": None, "links": [], "media": []} for i, title in enumerate(titles)]
        keep.append({"id": "hub", "serverId": "srvHub", "type": "note", "title": "Hub", "order": 1,
                     "text": "\n".join(f"https://keep.google.com/#NOTE/srvT{i}" for i in range(len(titles))),
                     "items": [], "color": "DEFAULT", "pinned": False, "archived": False, "trashed": False, "labels": [],
                     "created": None, "edited": None, "links": [], "media": []})
        names = ob.js(PRELUDE + f"""
            const p = app.plugins.plugins['full-keep-mode'];
            const json = {json.dumps(json.dumps({"format": "full-keep-mode-export", "version": 1, "notes": keep}))};
            const importedBefore = p.settings.importedAt;
            await p.importKeep({{ files: [{{ path: 'keep-export/notes.json', name: 'notes.json', text: async () => json, bytes: async () => new ArrayBuffer(0) }}] }}, FOLDER + '/names');
            p.settings.importedAt = importedBefore; await p.saveSharedSettings(); await wait(1500);
            const files = app.vault.getMarkdownFiles().filter(f => f.path.startsWith(FOLDER + '/names/'));
            const hub = files.find(f => f.basename === 'Hub');
            return {{ names: files.map(f => f.basename).sort(),
                reachable: files.every(f => app.metadataCache.getFirstLinkpathDest(f.basename, '') === f),
                hubLinks: Object.keys(app.metadataCache.resolvedLinks[hub.path] ?? {{}}).length,
                unresolved: Object.keys(app.metadataCache.unresolvedLinks[hub.path] ?? {{}}) }};""")
        check("imported notes get names a link always finds (no spaces at the ends, no # ^ | [ ], one way to store an accent)",
              names["names"] == sorted(["Leading space", "Trailing space", "C notes", "draft plan", "ab choice", "x2 maths",
                                        "Same", "Same 2", "L\u00f6sung", "L\u00f6sung 2", "hello there", "Hub"]) and names["reachable"], names)
        check("…and Keep's links between them all find their notes", names["hubLinks"] == len(titles) and names["unresolved"] == [], names)

        # A note whose name a link can't find (a space at the end, from another importer): a
        # click on a link to it opens it - Obsidian would create a new, empty note instead.
        links = ob.js(PRELUDE + """
            // The tab in front (the board's): links opened "in place" go there. Put back afterwards.
            window.__home = app.workspace.getMostRecentLeaf(); window.__homeState = window.__home?.getViewState();
            const mk = async (name, text) => { const path = FOLDER + '/' + name + '.md'; const f = app.vault.getAbstractFileByPath(path);
                if (f) await app.vault.modify(f, text); else await app.vault.create(path, text); return path; };
            await mk('Spaced note ', 'The real text');
            await mk('Linker', 'See [[Spaced note ]] here.');
            await wait(800);
            const before = app.vault.getMarkdownFiles().length;
            const opened = [];
            for (const [link, leaf] of [['Spaced note ', false], ['Spaced note', false], ['spaced  NOTE', 'tab']]) {
                await app.workspace.openLinkText(link, FOLDER + '/Linker.md', leaf); await wait(600);
                opened.push(app.workspace.getActiveFile()?.path ?? null);
            }
            await app.workspace.openLinkText('A note that does not exist yet', FOLDER + '/Linker.md', false); await wait(600);
            const made = app.vault.getAbstractFileByPath(FOLDER + '/A note that does not exist yet.md') ?? app.vault.getMarkdownFiles().find(f => f.basename === 'A note that does not exist yet');
            const after = app.vault.getMarkdownFiles().length;
            if (made) await app.vault.trash(made, true);
            return { opened, extraNotes: after - before, newNote: !!made };""")
        check("a link to a note whose name has a space at its end opens that note, never a new empty one",
              links == {"opened": [f"{FOLDER}/Spaced note .md"] * 3, "extraNotes": 1, "newNote": True}, links)
        clicked = ob.js(PRELUDE + """const leaf = newTab();
            await leaf.openFile(app.vault.getAbstractFileByPath(FOLDER + '/Linker.md'), { state: { mode: 'source', source: false } });
            app.workspace.setActiveLeaf(leaf, { focus: true }); await wait(1200); window.__linkerLeaf = leaf;
            const el = [...leaf.view.contentEl.querySelectorAll('.cm-hmd-internal-link')].find(e => e.textContent.includes('Spaced'));
            if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + 5, y: r.top + r.height / 2 };""")
        before = ob.js("return app.vault.getMarkdownFiles().length;")
        if clicked:
            ob.mouse("mouseMoved", clicked["x"], clicked["y"], 0)
            ob.mouse("mousePressed", clicked["x"], clicked["y"])
            ob.mouse("mouseReleased", clicked["x"], clicked["y"], 0)
            time.sleep(1.2)
        got = ob.js("return { file: app.workspace.getActiveFile()?.path ?? null, notes: app.vault.getMarkdownFiles().length };")
        check("…also clicked in a note", clicked is not None and got == {"file": f"{FOLDER}/Spaced note .md", "notes": before}, (clicked, got, before))
        # Close the tabs those links opened, and give the tab that was in front what it showed
        # before, in front again. Never close every tab: Obsidian then has none for a moment
        # (until a timer of its own, which waits long in a covered window), and the next
        # getLeaf('tab') fails ("No tab group found").
        ob.js(PRELUDE + """const home = window.__home, state = window.__homeState;
            app.workspace.getLeavesOfType('markdown').filter(l => l !== home && (l.view.file?.path?.includes('Spaced note') || l === window.__linkerLeaf)).forEach(l => l.detach());
            if (home?.parent) {
                if (home.view?.file?.path !== state?.state?.file || home.view?.getViewType() !== state?.type) await home.setViewState(state);
                app.workspace.setActiveLeaf(home, { focus: false });
            }
            if (!app.workspace.getMostRecentLeaf()) throw new Error('no tab left in the main area');
            return 1;""")

        # Renaming a note with a Keep title: a tidier name (only spaces or characters a name can't
        # hold differ) keeps the title; a new name (other words) becomes the title. While "rename"
        # runs, Obsidian's cache of the note's properties is sometimes still under the old name
        # (seen after restarts, by chance otherwise): that case is made here on purpose ("late").
        renames = ob.js(PRELUDE + """
            const mc = app.metadataCache, trigger = app.vault.trigger, out = {};
            try {
                for (const late of [false, true]) {
                    const f = await app.vault.create(FOLDER + '/Meeting 11 59 PM .md', '---\\nkeep_title: "Meeting 11:59 PM "\\n---\\ntext\\n');
                    await wait(800);
                    app.vault.trigger = function (name, file, oldPath) {
                        if (!late || name !== 'rename' || file !== f) return trigger.apply(this, arguments);
                        const getFileCache = mc.getFileCache, getCache = mc.getCache;
                        const cached = getFileCache.call(mc, file) ?? getCache.call(mc, oldPath);
                        mc.getFileCache = function (x) { return x === file ? null : getFileCache.call(this, x); };
                        mc.getCache = function (path) { return path === oldPath ? cached : getCache.call(this, path); };
                        try { return trigger.apply(this, arguments); } finally { mc.getFileCache = getFileCache; mc.getCache = getCache; }
                    };
                    await app.fileManager.renameFile(f, FOLDER + '/Meeting 11 59 PM.md'); await wait(1200);
                    const tidy = mc.getFileCache(f)?.frontmatter?.keep_title;
                    await app.fileManager.renameFile(f, FOLDER + '/Team lunch.md');
                    for (let i = 0; i < 15 && mc.getFileCache(f)?.frontmatter?.keep_title !== 'Team lunch'; i++) await wait(200);
                    out[late ? 'late' : 'now'] = { tidy, other: mc.getFileCache(f)?.frontmatter?.keep_title };
                    app.vault.trigger = trigger;
                    await app.vault.trash(f, true); await wait(300);
                }
            } finally {
                app.vault.trigger = trigger;
            }
            return out;""")
        check("renaming a note to a tidier name keeps its Keep title; a new name becomes the title (also while Obsidian's cache lags)",
              renames == {case: {"tidy": "Meeting 11:59 PM ", "other": "Team lunch"} for case in ("now", "late")}, renames)

        # Imported notes look exactly like in Keep: Keep's plain text never turns into Markdown
        # (headings, lists, maths, code, tags...), and Keep's own formatting comes along.
        tricky = ["# not a heading", "> not a quote", "1. one", "1. one again", "- dash", "* star", "______",
                  "price $5 and $6", "file_name and _under_ *star* `tick` ==eq== ~~strike~~",
                  "<b>tag</b> #hashtag [[wiki]] [x](y) [1, 4]", "    indented", "%%c%%",
                  "https://example.com/a_b_c?x=$1 <https://x.org/a_b>", "back\\slash", "---", "a ^block", "&amp; entity"]
        span = lambda style, text: f'<span style="{style}">{text}</span>'
        takeout = [
            {"title": "Tricky", "textContent": "\n".join(tricky), "isTrashed": False, "isPinned": False, "isArchived": False,
             "color": "DEFAULT", "userEditedTimestampUsec": 1700000000000000},
            {"title": "Formatted", "textContent": "Bold: and italic and under\nA heading", "isTrashed": False, "isPinned": False,
             "isArchived": False, "color": "DEFAULT", "userEditedTimestampUsec": 1700000000000000,
             "textContentHtml": "<p>" + span("font-weight:700", "Bold: ") + span("font-weight:400", "and ") + span("font-style:italic", "italic")
                                + span("font-weight:400", " and ") + span("text-decoration:underline", "under") + "</p><h2>" + span("", "A heading") + "</h2>"},
            {"title": "Tricky list", "isTrashed": False, "isPinned": False, "isArchived": False, "color": "DEFAULT",
             "userEditedTimestampUsec": 1700000000000000,
             "listContent": [{"text": "# not a heading", "textHtml": "<p>" + span("", "# not a heading") + "</p>", "isChecked": False},
                             {"text": "1. numbered", "isChecked": False}, {"text": "bold item", "textHtml": "<p>" + span("font-weight:700", "bold item") + "</p>", "isChecked": False}]},
        ]
        looks = ob.js(PRELUDE + f"""
            const p = app.plugins.plugins['full-keep-mode'];
            const notes = {json.dumps(takeout)};
            const importedBefore = p.settings.importedAt;
            await p.importKeep({{ files: notes.map(n => ({{ path: 'Keep/' + n.title + '.json', name: n.title + '.json', text: async () => JSON.stringify(n), bytes: async () => new ArrayBuffer(0) }})) }}, FOLDER + '/looks');
            p.settings.importedAt = importedBefore; await p.saveSharedSettings(); await wait(800);
            const out = {{}};
            for (const name of ['Tricky', 'Formatted', 'Tricky list']) {{
                const leaf = newTab();
                await leaf.openFile(app.vault.getAbstractFileByPath(FOLDER + '/looks/' + name + '.md'), {{ state: {{ mode: 'source', source: false }} }});
                await wait(1200);
                const cm = leaf.view.editor.cm; cm.contentDOM.blur(); await wait(300);
                const lines = [...cm.contentDOM.querySelectorAll('.cm-line')].filter(l => !l.closest('.cm-embed-block'));
                out[name] = {{ text: lines.map(l => l.innerText.replace(/\\u00a0/g, ' ').trimEnd().replace(/^ (?=\\S)/, '')).filter(t => t.trim()),
                    marks: [...cm.contentDOM.querySelectorAll('.cm-strong, .cm-em, .cm-header-2, .cm-html-embed u, u')].map(e => e.className.split(' ').find(c => /strong|em|header/.test(c)) ?? e.tagName.toLowerCase()) }};
                leaf.detach();
            }}
            return out;""")
        check("imported Keep text shows exactly as in Keep (no headings, lists, maths, code or tags out of it)",
              looks["Tricky"]["text"] == tricky and not looks["Tricky"]["marks"], looks["Tricky"])
        check("…Keep's bold, italic, underline and headings come along",
              looks["Formatted"]["text"] == ["Bold: and italic and under", "A heading"]
              and {"cm-strong", "cm-em", "cm-header", "u"} <= set(looks["Formatted"]["marks"]), looks["Formatted"])
        check("…also in checklists", looks["Tricky list"]["text"] == ["# not a heading", "1. numbered", "bold item"]
              and looks["Tricky list"]["marks"] == ["cm-strong"], looks["Tricky list"])

        # Pasting several lines into an item: plain lines become lines of the item, pasted
        # items stay items, whatever indentation they had before.
        def paste_into(name, note, line_no, text):
            open_note(name, note)
            ob.js(PRELUDE + f"""const cm = window.__tcLeaf.view.editor.cm; const l = cm.state.doc.line({line_no});
                cm.focus(); cm.dispatch({{ selection: {{ anchor: l.to }} }}); await wait(150);
                const dt = new DataTransfer(); dt.setData('text/plain', {json.dumps(text)});
                cm.contentDOM.dispatchEvent(new ClipboardEvent('paste', {{ clipboardData: dt, bubbles: true, cancelable: true }})); await wait(500);""")
            return text_now()
        def text_now():
            return text()
        pasted = paste_into("paste one", "- [ ] A\n- [ ] B\n", 1, "line1\n\t\tline2\n- [ ] C\n\t- [ ] D\n  more")
        check("pasting lines into an item keeps them in the checklist, lined up",
              pasted == "- [ ] Aline1\n\tline2\n- [ ] C\n\t- [ ] D\n\t\tmore\n- [ ] B\n", repr(pasted))
        pasted = paste_into("paste two", "- [ ] A\n- [ ] \n- [ ] B\n", 2, "\t- [ ] X\n\t\tsecond\n\t\tthird")
        check("…and a copied item with its lines lands at this level", pasted == "- [ ] A\n- [ ] X\n\tsecond\n\tthird\n- [ ] B\n", repr(pasted))

        # Asking for a GitHub star: once, a week after an import or after two weeks of use.
        star = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
            const saved = { firstUsed: p.settings.firstUsed, importedAt: p.settings.importedAt, starAsked: p.settings.starAsked };
            const notices = () => [...document.querySelectorAll('.notice')].filter(n => n.textContent.includes('Star on GitHub'));
            notices().forEach(n => n.remove());
            const day = 24 * 60 * 60 * 1000, now = Date.now();
            Object.assign(p.settings, { firstUsed: 0, importedAt: 0, starAsked: false });
            const first = await p.maybeAskForStar(now);
            const started = p.settings.firstUsed === now;
            const early = await p.maybeAskForStar(now + 13 * day);
            const asked = await p.maybeAskForStar(now + 15 * day);
            const shown = notices().length;
            const links = [...(notices()[0]?.querySelectorAll('a') ?? [])].map(l => l.textContent + ' ' + l.getAttribute('href'));
            notices()[0]?.querySelector('.fkm-star-no')?.click(); await wait(500);
            const gone = notices().length === 0;
            const again = await p.maybeAskForStar(now + 30 * day);
            // With an import: a week after it.
            Object.assign(p.settings, { firstUsed: now, importedAt: now + day, starAsked: false });
            const beforeWeek = await p.maybeAskForStar(now + 7 * day);
            const afterWeek = await p.maybeAskForStar(now + 8.5 * day);
            notices().forEach(n => n.remove());
            Object.assign(p.settings, saved); await p.saveSharedSettings();
            return { first, started, early, asked, shown, links, gone, again, beforeWeek, afterWeek };""")
        check("asks once for a GitHub star, after two weeks of use; \"No thanks\" closes it for good",
              {k: star[k] for k in ("first", "started", "early", "asked", "shown", "gone", "again")}
              == {"first": False, "started": True, "early": False, "asked": True, "shown": 1, "gone": True, "again": False}, star)
        check("…with a star and a coffee link", star["links"] == ["Star on GitHub https://github.com/Leuenberger/obsidian-full-Keep-mode", "Buy me a coffee https://ko-fi.com/gabrielleuenberger", "No thanks #"], star["links"])
        check("…or a week after importing from Keep", (star["beforeWeek"], star["afterWeek"]) == (False, True), star)

        print("Settings and opt-out")
        open_note("no sinking", HEAD + "- [ ] A\n- [ ] B", settings={"sinkTicked": False})
        click_checkbox("A")
        check("with \"Move ticked items down\" off, a ticked item stays", body() == "- [x] A\n- [ ] B", body())
        open_note("opted out", "---\nfull-keep-mode: false\n---\n" + HEAD + "- [ ] A\n- [ ] B", settings={"sinkTicked": True})
        time.sleep(1)
        click_checkbox("A")
        grips = ob.js("return window.__tcLeaf.view.editor.cm.contentDOM.querySelectorAll('.fkm-grip').length;")
        check("a note with full-keep-mode: false is left alone", body() == "- [x] A\n- [ ] B" and grips == 0, (body(), grips))

        print("Board")
        has_board = ob.js("return typeof app.plugins.plugins['full-keep-mode'].registerBasesView === 'function';")
        hidden = ob.js("return document.visibilityState === 'hidden';")
        if not has_board:
            print("  skipped: this Obsidian has no Bases (1.10 or later needed)")
        elif hidden:
            # A hidden window (minimised, covered, screen off) doesn't draw, so the board
            # never lays out its cards and mouse drags stall.
            print("  skipped: the Obsidian window is hidden; keep it visible to test the board")
        else:
            open_board({"Card A": 300, "Card B": 200, "Card C": 100})
            bar = ob.js("""const el = window.__fkmBoard.view.containerEl;
                return { inBoard: !!el.querySelector('.fkm-take-note'), boards: el.querySelectorAll('.fkm-board').length,
                         anywhere: document.querySelectorAll('.fkm-take-note').length };""")
            check("the board has a \"Take a note…\" bar", bar["inBoard"], bar)
            check("cards are in board order", card_order() == ["Card A", "Card B", "Card C"], card_order())
            top = ob.js("""const el = window.__fkmBoard.view.containerEl;
                const header = el.querySelector(':scope > .view-header');
                return { parts: [...el.querySelectorAll('.fkm-board-bar > *')].map(e => e.className.split(' ')[0]),
                         heading: el.querySelector('.fkm-board-heading-text')?.textContent ?? null,
                         obsidianHeader: header ? getComputedStyle(header).display : null };""")
            check("Keep's top bar: ☰, \"Notes\" and the search field, with no Obsidian title bar above it",
                  top == {"parts": ["fkm-search-menu", "fkm-board-heading", "fkm-search"], "heading": "Notes", "obsidianHeader": "none"}, top)
            pre = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                const files = () => app.vault.getMarkdownFiles().filter(f => f.path.startsWith(FOLDER + '/Card'));
                const ready = () => files().every(f => (p.popupPool ?? []).some(e => e.file === f && e.leaf.view?.file === f));
                const mtimes = files().map(f => f.stat.mtime).join();
                const recent = app.workspace.getLastOpenFiles().join();
                for (let i = 0; i < 60 && !ready(); i++) await wait(250);
                await wait(300);
                return { ready: ready(), wrote: files().map(f => f.stat.mtime).join() !== mtimes, recentSame: app.workspace.getLastOpenFiles().join() === recent };""")
            check("the notes on screen are loaded beforehand, writing nothing and not counted as opened",
                  pre == {"ready": True, "wrote": False, "recentSame": True}, pre)
            a, c = card_center("Card A"), card_center("Card C")
            ob.mouse("mouseMoved", c["x"], c["y"], 0)
            ob.mouse("mousePressed", c["x"], c["y"])
            for k in range(1, 11):
                ob.mouse("mouseMoved", c["x"] + (a["x"] - c["x"]) * k / 10, c["y"] + (a["y"] - c["y"]) * k / 10)
                time.sleep(0.04)
            ob.mouse("mouseReleased", a["x"], a["y"])
            time.sleep(2)
            check("dragging a card onto another puts it in that card's place", card_order() == ["Card C", "Card A", "Card B"], card_order())
            check("…without opening the note", modal_open() == 0)

            b = card_center("Card B")
            # Count the notes loaded into an editor while the card opens (none: it's ready).
            ob.js("""const p = app.plugins.plugins['full-keep-mode']; const proto = Object.getPrototypeOf(p.popupPool[0].leaf);
                window.__loads = 0; window.__openFile = proto.openFile;
                proto.openFile = function (...a) { window.__loads++; return window.__openFile.apply(this, a); }; return 1;""")
            ob.mouse("mouseMoved", b["x"], b["y"], 0)
            ob.mouse("mousePressed", b["x"], b["y"])
            ob.mouse("mouseReleased", b["x"], b["y"])
            time.sleep(1.5)
            loads = ob.js("""const p = app.plugins.plugins['full-keep-mode']; Object.getPrototypeOf(p.popupPool[0].leaf).openFile = window.__openFile;
                const m = [...(p.openNotes ?? [])].pop(); return { loads: window.__loads, note: m?.leaf?.view?.file?.basename ?? null };""")
            check("clicking a card still opens it in the pop-up", modal_open() == 1)
            check("…at once: its note was ready, nothing is loaded", loads == {"loads": 0, "note": "Card B"}, loads)
            labels = ob.js("return [...document.querySelectorAll('.fkm-note-modal .view-actions .clickable-icon')].map(b => b.getAttribute('aria-label').split('\\n')[0]);")
            check("the pop-up's top bar has Undo, Redo, Pin and Colour", all(x in labels for x in ("Undo", "Redo", "Pin", "Colour")), labels)
            pin_icon = "return [...document.querySelector('.fkm-note-modal .fkm-pin-button svg').classList].find(c => c.startsWith('fkm-pin')) ?? null;"
            icon_before = ob.js(pin_icon)
            ob.js(PRELUDE + "document.querySelector('.fkm-note-modal .fkm-pin-button').click(); await wait(800);")
            check("the Pin button pins the note", frontmatter("Card B").get("keep_pinned") is True, frontmatter("Card B"))
            icon_after = ob.js(pin_icon)
            check("Keep's pin: outlined, and filled once pinned (not crossed out)", (icon_before, icon_after) == ("fkm-pin", "fkm-pin-filled"), (icon_before, icon_after))
            orders = ob.js(PRELUDE + """return app.vault.getMarkdownFiles().filter(f => f.path.startsWith(FOLDER + '/Card')).map(f => [f.basename, app.metadataCache.getFileCache(f)?.frontmatter?.keep_order]);""")
            top_b = dict(orders)["Card B"]
            check("…and moves it to the top of the pinned notes, like Keep", all(top_b > o for n, o in orders if n != "Card B" and o is not None), orders)
            ob.js(PRELUDE + """document.querySelector('.fkm-note-modal .fkm-color-button').click(); await wait(400);
                const item = [...document.querySelectorAll('.menu .menu-item')].find(i => i.textContent.trim() === 'Fog');
                item.click(); await wait(800);""")
            check("the Colour button sets the colour", frontmatter("Card B").get("keep_color") == "blue", frontmatter("Card B"))
            colored = ob.js(PRELUDE + "await wait(500); return [...document.querySelectorAll('.fkm-note-modal')].pop()?.classList.contains('fkm-color-blue');")
            check("…and the open pop-up takes the colour, like in Keep", colored, colored)
            gap = ob.js("""const m = [...document.querySelectorAll('.fkm-note-modal')].pop(); const t = m.querySelector('.fkm-title') ?? m.querySelector('.inline-title');
                return Math.round(t.getBoundingClientRect().top - m.querySelector('.view-header').getBoundingClientRect().bottom);""")
            check("the title stands right under the pop-up's buttons, without a big gap", 0 <= gap <= 12, gap)
            press_escape()
            time.sleep(1)
            check("a pinned note moves to the top of the board", card_order()[0] == "Card B", card_order())

            # Cards like Keep's: unticked items, "+ N ticked items"; ticking on a card works.
            ob.js(PRELUDE + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md');
                await app.vault.modify(f, '---\\nkeep_order: 300\\n---\\n- [ ] Milk\\n- [x] Eggs\\n- [ ] Bread\\n'); await wait(1500);""")
            card = ob.js("""const c = [...document.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card A.md'));
                return { items: [...c.querySelectorAll('.fkm-card-item-text')].map(e => e.textContent), ticked: c.querySelector('.fkm-card-ticked')?.textContent };""")
            check("a card shows the unticked items and \"+ 1 ticked item\"", card == {"items": ["Milk", "Bread"], "ticked": "+ 1 ticked item"}, card)
            multi = ob.js(PRELUDE + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md'); const before = await app.vault.read(f);
                await app.vault.modify(f, before.replace('- [ ] Bread\\n', '- [ ] Bread\\n\\tbrown, sliced\\n- [x] Jam\\n\\tstrawberry\\n')); await wait(1500);
                const c = [...document.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card A.md'));
                const out = { items: [...c.querySelectorAll('.fkm-card-item-text')].map(e => e.innerText), text: [...c.querySelectorAll('.fkm-card-text')].map(e => e.textContent),
                    ticked: c.querySelector('.fkm-card-ticked')?.textContent };
                await app.vault.modify(f, before); await wait(1200); return out;""")
            check("an item's own lines (Shift+Enter) show with it on its card, like in the note",
                  multi == {"items": ["Milk", "Bread\nbrown, sliced"], "text": [], "ticked": "+ 2 ticked items"}, multi)
            # The card and the note it opens list the same items, and count the same ticked ones
            # (2.5.32's didn't: an unticked item under a ticked one was on the card only).
            same = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                const f = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md'); const before = await app.vault.read(f);
                await app.vault.modify(f, '- [x] Done\\n\\t- [ ]\\u00a0open under done\\n\\t- [x] done too\\n- [ ] Open\\n\\t- [ ] Sub\\nloose line\\n\\t- [x] Sub done\\n- [ ] Last\\n'); await wait(1500);
                const c = [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path === f.path);
                const card = { items: [...c.querySelectorAll('.fkm-card-item-text')].map(e => e.textContent.split('\\n')[0]), ticked: c.querySelector('.fkm-card-ticked')?.textContent.replace('+ ', '') };
                c.click(); await wait(1800);
                const m = [...p.openNotes].find(m => m.leaf?.view?.file?.path === f.path);
                const el = m?.leaf.view.editor.cm.contentDOM;
                const note = el && { items: [...el.querySelectorAll('.cm-line.fkm-item')].map(l => l.innerText.trim()), ticked: el.querySelector('.fkm-ticked-label')?.textContent };
                m?.close(); await wait(600);
                await app.vault.modify(f, before); await wait(1200);
                return { card, note };""")
            check("a card and the note it opens list the same items (also an unticked one under a ticked one)",
                  same["card"] == same["note"] == {"items": ["Open", "Sub", "Last"], "ticked": "4 ticked items"}, same)
            ob.js(PRELUDE + """const c = [...document.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card A.md'));
                c.querySelector('.fkm-card-check').click(); await wait(1500);""")
            ticked = ob.js(PRELUDE + "return await app.vault.read(app.vault.getAbstractFileByPath(FOLDER + '/Card A.md'));")
            check("ticking on a card ticks the item (in its place, like in the note)", ticked.endswith("- [x] Milk\n- [x] Eggs\n- [ ] Bread\n"), repr(ticked))
            check("…and doesn't open the note", modal_open() == 0)

            # Keep's exact colours, and the open note's top bar takes the colour too.
            colours = ob.js(PRELUDE + """const card = [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md'));
                document.body.classList.contains('theme-light');
                return { card: getComputedStyle(card).backgroundColor, cls: card.className, light: document.body.classList.contains('theme-light') };""")
            check("cards have Keep's colours (Fog for blue)", not colours["light"] or colours["card"] == "rgb(203, 240, 248)", colours)

            # A pop-up stays with its board's tab while another tab is in front.
            ob.js(PRELUDE + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md');
                window.__otherTab = newTab(); await window.__otherTab.openFile(app.vault.getAbstractFileByPath(FOLDER + '/Card C.md'));
                app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(600);
                [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click();
                await wait(1200);""")
            header = ob.js("""const m = [...document.querySelectorAll('.fkm-note-modal')].pop(); const h = m?.querySelector('.view-header'); return h ? getComputedStyle(h).backgroundColor : null;""")
            check("the open note's top bar has the note's colour", header == "rgb(203, 240, 248)" or not colours["light"], header)
            def tab_click(js):
                r = ob.js(js)
                ob.mouse("mouseMoved", r["x"], r["y"], 0); ob.mouse("mousePressed", r["x"], r["y"]); ob.mouse("mouseReleased", r["x"], r["y"], 0)
                time.sleep(1)
            def popup_state():
                return ob.js("""const m = [...document.querySelectorAll('.fkm-note-modal')].pop(); return m ? (m.closest('.modal-container').classList.contains('fkm-hidden') ? 'hidden' : 'shown') : 'closed';""")
            tab_click("const r = window.__otherTab.tabHeaderEl.getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 };")
            away = popup_state()
            tab_click("const r = window.__fkmBoard.tabHeaderEl.getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 };")
            back = popup_state()
            check("another tab can be opened while a note is popped up; back on the board it's still there", (away, back) == ("hidden", "shown"), (away, back))
            press_escape()
            ob.js("window.__otherTab.detach();")
            # A reminder's "Open" shows the note over its board.
            opened = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                const note = newTab(); await note.openFile(app.vault.getAbstractFileByPath(FOLDER + '/Card C.md'));
                app.workspace.setActiveLeaf(note, { focus: true }); await wait(400);
                const f = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md');
                p.showReminder(f, moment(), false); await wait(200);
                [...document.querySelectorAll('.notice a')].filter(a => a.textContent === 'Open').pop().click(); await wait(1800);
                // (the note is loaded into the pop-up's editor first: slower in an Obsidian just started)
                for (let i = 0; i < 40 && !document.querySelector('.fkm-note-modal'); i++) await wait(100);
                const active = app.workspace.getMostRecentLeaf()?.view?.getViewType();
                document.querySelectorAll('.notice').forEach(n => { if (n.textContent.includes('Card A')) n.remove(); });
                note.detach();
                return { active, popup: !!document.querySelector('.fkm-note-modal') };""")
            check("a reminder's \"Open\" shows the note popped up over the board", opened == {"active": "bases", "popup": True}, opened)
            press_escape()

            # A link in a pop-up opens the linked note in the pop-up (not in the board's tab
            # behind it); back returns to the first note, then to the board.
            ob.js(PRELUDE + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card B.md');
                await app.vault.modify(f, (await app.vault.read(f)) + '\\nSee [[Card C]] too\\n'); await wait(800);
                app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(300);
                // The moment the pop-up appears, its note is already there (it never slides in empty).
                window.__appeared = null;
                const watch = new MutationObserver(() => { const m = document.querySelector('.fkm-note-modal');
                    if (m && window.__appeared === null) window.__appeared = m.querySelectorAll('.cm-line').length; });
                watch.observe(document.body, { childList: true, subtree: true }); window.__watch = watch;
                [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click();
                await wait(1500); watch.disconnect();""")
            appeared = ob.js("return window.__appeared;")
            check("a note's pop-up appears with the note already in it (never empty)", isinstance(appeared, int) and appeared > 0, appeared)
            link = ob.js("""const m = [...document.querySelectorAll('.fkm-note-modal')].pop();
                const el = [...m.querySelectorAll('.cm-hmd-internal-link, .internal-link')].find(e => e.textContent.includes('Card C'));
                if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };""")
            if link:
                ob.mouse("mouseMoved", link["x"], link["y"], 0)
                ob.mouse("mousePressed", link["x"], link["y"])
                ob.mouse("mouseReleased", link["x"], link["y"], 0)
                time.sleep(1.5)
            where = lambda: ob.js("""const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop();
                return { popup: m ? m.leaf.view.file.basename : null, board: window.__fkmBoard.view.getViewType() };""")
            followed = where()
            check("a link in a pop-up opens the linked note in the pop-up; the board stays", link is not None and followed == {"popup": "Card C", "board": "bases"}, (link, followed))
            arrows = ob.js("""const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop();
                const shown = sel => { const e = m.leaf.containerEl.querySelector(sel); return !!e && getComputedStyle(e).display !== 'none'; };
                return { back: shown('.fkm-popup-back'), obsidian: shown('.view-header-nav-buttons') };""")
            check("…with a back arrow to the note the link was in (and no back and forward of Obsidian's)", arrows == {"back": True, "obsidian": False}, arrows)
            def escape_once():
                ob.call("Input.dispatchKeyEvent", type="keyDown", key="Escape", code="Escape", windowsVirtualKeyCode=27)
                ob.call("Input.dispatchKeyEvent", type="keyUp", key="Escape", code="Escape", windowsVirtualKeyCode=27)
                time.sleep(1)
            escape_once()
            back = where()
            escape_once()
            closed = where()
            check("…back returns to the note with the link, then to the board", (back, closed) == ({"popup": "Card B", "board": "bases"}, {"popup": None, "board": "bases"}), (back, closed))
            # Ctrl+F in a pop-up: the search in its note (not in the board behind it).
            ob.js(PRELUDE + """app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(300);
                [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click();
                await wait(1500); const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop(); m.leaf.view.editor.cm.focus(); await wait(300);""")
            for kind in ("rawKeyDown", "keyUp"):
                ob.call("Input.dispatchKeyEvent", type=kind, key="f", code="KeyF", windowsVirtualKeyCode=70, modifiers=2)
            time.sleep(0.8)
            search = ob.js("""const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop();
                const box = m?.modalEl.querySelector('.document-search-container');
                return { inPopup: !!box && getComputedStyle(box).display !== 'none', typing: !!box && box.contains(document.activeElement) };""")
            check("Ctrl+F in a note's pop-up searches that note", search == {"inPopup": True, "typing": True}, search)
            ob.js(PRELUDE + "[...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].forEach(n => n.closeForGood()); await wait(500);")
            ob.js(PRELUDE + "app.workspace.revealLeaf(window.__fkmBoard); app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(800);")

            # Ctrl+click (or a middle click) on a card, like in Keep's website: a new tab with
            # the board, and the note open over it.
            focus_new = ob.js("return app.vault.getConfig('focusNewTab') !== false;")
            def new_board_tab():
                return ob.js("""const p = app.plugins.plugins['full-keep-mode']; const active = app.workspace.getMostRecentLeaf();
                    const notes = [...(p.openNotes ?? [])].map(m => ({ note: m.leaf?.view?.file?.basename ?? null, board: m.boardLeaf === window.__fkmBoard ? 'old' : m.boardLeaf === active ? 'new' : 'other',
                        shown: !m.containerEl.hasClass('fkm-hidden') }));
                    return { boards: app.workspace.getLeavesOfType('bases').length, newBoardInFront: active !== window.__fkmBoard && !!p.boardOf(active), notes };""")
            def close_new_tabs():
                ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                    [...(p.openNotes ?? [])].forEach(m => m.closeForGood()); await wait(300);
                    app.workspace.getLeavesOfType('bases').filter(l => l !== window.__fkmBoard).forEach(l => l.detach());
                    app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true }); await wait(800);""")
            boards_before = ob.js("return app.workspace.getLeavesOfType('bases').length;")
            a = card_center("Card A")
            ob.mouse("mouseMoved", a["x"], a["y"], 0)
            for kind in ("mousePressed", "mouseReleased"):
                ob.call("Input.dispatchMouseEvent", type=kind, x=a["x"], y=a["y"], button="left", buttons=1 if kind == "mousePressed" else 0, clickCount=1, modifiers=2)
            time.sleep(2.5)
            got = new_board_tab()
            check("Ctrl+click on a card: a new tab with the board, the note open over it (like Keep's website)",
                  focus_new and got == {"boards": boards_before + 1, "newBoardInFront": True, "notes": [{"note": "Card A", "board": "new", "shown": True}]}, (focus_new, got))
            close_new_tabs()
            boards_before = ob.js("return app.workspace.getLeavesOfType('bases').length;")
            a = card_center("Card A")
            for kind in ("mousePressed", "mouseReleased"):
                ob.call("Input.dispatchMouseEvent", type=kind, x=a["x"], y=a["y"], button="middle", buttons=4 if kind == "mousePressed" else 0, clickCount=1)
            time.sleep(2.5)
            got = new_board_tab()
            check("…and a middle click", got == {"boards": boards_before + 1, "newBoardInFront": True, "notes": [{"note": "Card A", "board": "new", "shown": True}]}, got)
            close_new_tabs()

            # Ctrl+click on a link in a pop-up: the same, with the linked note; the first note
            # waits in its own tab.
            boards_before = ob.js("return app.workspace.getLeavesOfType('bases').length;")
            ob.js(PRELUDE + """[...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click();
                await wait(1500);""")
            link = ob.js("""const m = [...document.querySelectorAll('.fkm-note-modal')].pop();
                const el = [...m.querySelectorAll('.cm-hmd-internal-link, .internal-link')].find(e => e.textContent.includes('Card C'));
                if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };""")
            if link:
                ob.mouse("mouseMoved", link["x"], link["y"], 0)
                for kind in ("mousePressed", "mouseReleased"):
                    ob.call("Input.dispatchMouseEvent", type=kind, x=link["x"], y=link["y"], button="left", buttons=1 if kind == "mousePressed" else 0, clickCount=1, modifiers=2)
                time.sleep(2.5)
            got = new_board_tab()
            check("Ctrl+click on a link in a pop-up: a new tab with the board and the linked note over it",
                  got == {"boards": boards_before + 1, "newBoardInFront": True, "notes": [{"note": "Card B", "board": "old", "shown": False}, {"note": "Card C", "board": "new", "shown": True}]}, (link, got))
            close_new_tabs()

            # The pop-up's editor shows note after note: Obsidian's back (its arrows, the mouse's
            # back button, Alt+Left) must not bring an earlier note back into it.
            stale = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                const A = app.vault.getAbstractFileByPath(FOLDER + '/Card A.md'), B = app.vault.getAbstractFileByPath(FOLDER + '/Card B.md');
                const entry = p.popupPool.find(e => !e.busy && !e.loading) ?? p.newPopupEntry();
                for (const e of [...p.popupPool]) if (e !== entry && e.file === B && !e.busy) { e.leaf.detach(); p.popupPool.splice(p.popupPool.indexOf(e), 1); }
                await p.loadInto(entry, A); await p.loadInto(entry, B); // this editor showed Card A before
                [...window.__fkmBoard.view.containerEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click();
                await wait(1500);
                const m = [...(p.openNotes ?? [])].pop(); const used = m?.leaf === entry.leaf;
                m?.leaf.history.back(); await wait(1200);
                const now = [...(p.openNotes ?? [])].map(n => n.leaf?.view?.file?.basename);
                [...(p.openNotes ?? [])].forEach(n => n.closeForGood()); await wait(500);
                return { used, now };""")
            check("Obsidian's back in a pop-up goes back like the pop-up's own (here: to the board), never to an earlier note",
                  stale == {"used": True, "now": []}, stale)

            # Behind an open note the board isn't redrawn at every save while typing; it catches
            # up once the note is closed.
            renders = ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode']; const board = p.boardOf(window.__fkmBoard);
                let n = 0; const orig = board.render; board.render = function () { n++; return orig.apply(this, arguments); };
                [...board.boardEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card B.md')).querySelector('.fkm-card-title').click(); await wait(1500);
                const f = app.vault.getAbstractFileByPath(FOLDER + '/Card C.md'); const before = await app.vault.read(f);
                for (let i = 0; i < 3; i++) { await app.vault.modify(f, before + 'typing ' + i + '\\n'); await wait(700); }
                const whileOpen = n;
                [...(p.openNotes ?? [])].forEach(m => m.close()); await wait(1200);
                const card = [...board.boardEl.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card C.md'));
                const updated = !!card && card.textContent.includes('typing 2');
                board.render = orig; await app.vault.modify(f, before); await wait(1000);
                return { whileOpen, after: n - whileOpen, updated };""")
            check("behind an open note the board isn't redrawn at every save; it catches up when the note closes",
                  renders["whileOpen"] == 0 and renders["after"] >= 1 and renders["updated"], renders)

            # "Take a note…": like Keep, an empty "Title" and "Note", the cursor ready in the
            # note; a title can have any characters; untouched, the note is thrown away.
            # (The new note is the one in the open "new note" pop-up - never "the newest file",
            # which could be one of the user's.)
            new_note = """const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].find(m => m.isNew);"""
            ob.js(PRELUDE + "window.__fkmBoard.view.containerEl.querySelector('.fkm-take-note').click(); await wait(1500);")
            fresh = ob.js(PRELUDE + new_note + """ if (!m) return null; await wait(300);
                const el = m.modalEl; const cm = m.leaf.view.editor.cm; const title = el.querySelector('.fkm-title');
                const obsidianTitle = el.querySelector('.inline-title:not(.fkm-title)');
                return { path: m.file.path, title: title?.textContent, placeholder: title && getComputedStyle(title, '::before').content,
                    obsidianTitle: obsidianTitle ? getComputedStyle(obsidianTitle).display : 'none',
                    note: el.querySelector('.fkm-placeholder')?.textContent ?? null, focused: cm.hasFocus };""")
            check("\"Take a note…\" opens a new note in the pop-up: empty \"Title\" and \"Note\", the cursor ready",
                  fresh is not None and fresh["title"] == "" and fresh["placeholder"] == '"Title"' and fresh["obsidianTitle"] == "none"
                  and fresh["note"] == "Note" and fresh["focused"] is True, fresh)
            press_escape()
            gone = ob.js(f"return !app.vault.getAbstractFileByPath({json.dumps(fresh and fresh['path'])});")
            check("…which is thrown away when closed untouched", gone, fresh)
            ob.js(PRELUDE + "window.__fkmBoard.view.containerEl.querySelector('.fkm-take-note').click(); await wait(1500);")
            box = ob.js(PRELUDE + new_note + """ const r = m.modalEl.querySelector('.fkm-title').getBoundingClientRect();
                return { x: r.left + 20, y: r.top + r.height / 2, path: m.file.path };""")
            ob.mouse("mouseMoved", box["x"], box["y"], 0)
            ob.mouse("mousePressed", box["x"], box["y"])
            ob.mouse("mouseReleased", box["x"], box["y"], 0)
            time.sleep(0.3)
            ob.call("Input.insertText", text="Sept/Oct: 50%?")
            time.sleep(0.3)
            ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r", unmodifiedText="\r")
            ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
            time.sleep(1.2)
            ob.call("Input.insertText", text="Milk")
            time.sleep(1)
            named = ob.js(PRELUDE + new_note + """ await wait(300); return { path: m.file.path, title: app.metadataCache.getFileCache(m.file)?.frontmatter?.keep_title,
                text: m.leaf.view.editor.getValue() };""")
            check("…a title with any characters (it's kept as written; the file name leaves out what it can't have)",
                  named["title"] == "Sept/Oct: 50%?" and named["path"].endswith("SeptOct 50%.md"), named)
            check("…Enter in the title goes on to the note's text", named["text"].endswith("Milk"), named)
            press_escape()
            kept = ob.js(f"const f = app.vault.getAbstractFileByPath({json.dumps(named['path'])}); return f ? await app.vault.read(f) : null;")
            check("…and a note with text is kept", kept is not None and kept.endswith("Milk"), kept)
            ob.js(f"const f = app.vault.getAbstractFileByPath({json.dumps(named['path'])}); if (f) await app.vault.trash(f, true);")

            # Search bar, labels and "New list".
            order = ob.js("""const el = window.__fkmBoard.view.containerEl;
                return [...el.querySelectorAll('.fkm-board .fkm-search, .fkm-board .fkm-take-note')].map(e => e.className);""")
            check("an always-visible search bar above \"Take a note…\"", order == ["fkm-search", "fkm-take-note"], order)
            ob.js(PRELUDE + """const f = app.vault.getAbstractFileByPath(FOLDER + '/Card C.md');
                await app.vault.modify(f, (await app.vault.read(f)) + 'A zebra crossing\\n'); await wait(800);
                const input = window.__fkmBoard.view.containerEl.querySelector('.fkm-search input');
                input.value = 'zebra'; input.dispatchEvent(new Event('input')); await wait(500);""")
            for _ in range(10):  # the search reads all notes; give it time on a big vault
                if card_order() == ["Card C"]:
                    break
                time.sleep(0.5)
            check("searching finds notes by their text", card_order() == ["Card C"], (card_order(), ob.js("""const p = app.plugins.plugins['full-keep-mode']; return { text: p.boardFilter.text, n: p.boardFilter.matches?.size, input: window.__fkmBoard.view.containerEl.querySelector('.fkm-search input')?.value, inputs: document.querySelectorAll('.fkm-search input').length, boards: p.boards.size ?? p.boards.length, modals: document.querySelectorAll('.fkm-note-modal').length, leaves: app.workspace.getLeavesOfType('bases').map(l => l.view.file?.path) };""")))
            ob.js(PRELUDE + "window.__fkmBoard.view.containerEl.querySelector('.fkm-search-clear').click(); await wait(1500);")
            check("…and clearing the search shows all again", len(card_order()) == 3, card_order())
            found = ob.js(PRELUDE + """await app.vault.create(FOLDER + '/Old zebra notes.md', '---\\nkeep_archived: true\\n---\\nA zebra once\\n'); await wait(800);
                const input = window.__fkmBoard.view.containerEl.querySelector('.fkm-search input');
                input.value = 'zebra'; input.dispatchEvent(new Event('input')); await wait(1500);
                const el = window.__fkmBoard.view.containerEl;
                const out = [...el.querySelectorAll('.fkm-board-section')].map(s => [s.querySelector('.fkm-board-section-title')?.textContent ?? null,
                    ...[...s.querySelectorAll('.fkm-card')].map(c => c.dataset.path.split('/').pop().replace('.md', ''))]);
                input.value = ''; input.dispatchEvent(new Event('input')); await wait(1200);
                await app.vault.trash(app.vault.getAbstractFileByPath(FOLDER + '/Old zebra notes.md'), true); await wait(500);
                return out;""")
            check("a search shows the archived notes that match too, in a section of their own at the end", found == [["Others", "Card C"], ["Archive", "Old zebra notes"]], found)
            ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                await p.setLabel(app.vault.getAbstractFileByPath(FOLDER + '/Card A.md'), 'Fruit', true); await wait(800);
                app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true });
                await p.showOnBoard('label:Fruit'); await wait(1500);""")
            chip = ob.js("return window.__fkmBoard.view.containerEl.querySelector('.fkm-board-heading-text')?.textContent ?? null;")
            check("a label shows only its notes, named in the top bar like Keep", card_order() == ["Card A"] and chip == "Fruit", (card_order(), chip))
            ob.js(PRELUDE + "window.__fkmBoard.view.containerEl.querySelector('.fkm-take-note-list').click(); await wait(1500);")
            new_text = ob.js("""const f = app.vault.getMarkdownFiles().sort((a, b) => b.stat.ctime - a.stat.ctime)[0];
                return await app.vault.read(f);""")
            boxes = ob.js("return document.querySelectorAll('.fkm-new-note-modal input.task-list-item-checkbox').length;")
            check("\"New list\" starts a checklist, with the label shown", new_text == '---\ntags:\n  - "Fruit"\n---\n- [ ] ' and boxes == 1, (new_text, boxes))
            press_escape()
            ob.js(PRELUDE + "await app.plugins.plugins['full-keep-mode'].showOnBoard('notes'); await wait(1200);")
            check("\"Notes\" shows all notes again", len(card_order()) == 3, card_order())

            # Keep's "Edit labels" (side menu): rename a label in all its notes, or delete it.
            # Names no real note has: renaming changes every note in the vault with the label.
            ob.js(PRELUDE + """const p = app.plugins.plugins['full-keep-mode'];
                for (const [name, label] of [['Card A', 'fkm-test-fruit'], ['Card B', 'fkm-test-fruit'], ['Card C', 'fkm-test-veg']])
                    await p.setLabel(app.vault.getAbstractFileByPath(FOLDER + '/' + name + '.md'), label, true);
                await wait(1200);
                app.workspace.setActiveLeaf(window.__fkmBoard, { focus: true });
                await p.showOnBoard('label:fkm-test-fruit'); await wait(800);
                await p.openLabelsView(true); await wait(800);
                document.querySelector('.fkm-labels-edit').click(); await wait(600);""")
            def label_row_js(name, action):
                return PRELUDE + f"""const row = [...document.querySelectorAll('.fkm-edit-labels-row')].find(r => r.dataset.label === {json.dumps(name)});
                    const input = row.querySelector('input'); {action}"""
            def rename_label(name, to):
                return ob.js(label_row_js(name, f"""input.focus(); input.value = {json.dumps(to)};
                    input.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', bubbles: true, cancelable: true }})); await wait(1800);
                    return [...document.querySelectorAll('.fkm-edit-labels-error')].map(e => e.textContent).filter(Boolean);"""))
            errors = rename_label("fkm-test-fruit", "fkm-test-veg")
            check("Edit labels: renaming to a label that exists says so", errors == ["Label already exists"], errors)
            rename_label("fkm-test-fruit", "fkm test fruits")
            tags = [frontmatter(n).get("tags") for n in ("Card A", "Card B", "Card C")]
            check("Edit labels: renaming changes the label in all its notes", tags == [["Fruit", "fkm-test-fruits"], ["fkm-test-fruits"], ["fkm-test-veg"]], tags)
            time.sleep(0.5)
            chip = ob.js("return window.__fkmBoard.view.containerEl.querySelector('.fkm-board-heading-text')?.textContent ?? null;")
            check("…and the board showing it follows the new name", chip == "fkm-test-fruits" and sorted(card_order()) == ["Card A", "Card B"], (chip, card_order()))
            ob.js(label_row_js("fkm-test-fruits", """row.querySelector('.fkm-edit-labels-delete').click(); await wait(400);
                const text = document.querySelector('.fkm-confirm-modal p').textContent; window.__confirmText = text;
                [...document.querySelectorAll('.fkm-confirm-modal button')].find(b => b.textContent === 'Delete').click(); await wait(1800);"""))
            confirm_text = ob.js("return window.__confirmText;")
            check("Edit labels: deleting asks first, saying the notes stay", "2 notes" in confirm_text and "won't be deleted" in confirm_text, confirm_text)
            tags = [frontmatter(n).get("tags") for n in ("Card A", "Card B", "Card C")]
            exist = ob.js(PRELUDE + "return ['Card A', 'Card B', 'Card C'].every(n => app.vault.getAbstractFileByPath(FOLDER + '/' + n + '.md'));")
            check("…then removes the label from its notes, which stay", tags == [["Fruit"], None, ["fkm-test-veg"]] and exist, (tags, exist))
            rows = ob.js("return [...document.querySelectorAll('.fkm-edit-labels-row input')].map(i => i.value).filter(v => v.startsWith('fkm-test'));")
            check("…and from the list", rows == ["fkm-test-veg"], rows)
            ob.js(PRELUDE + "[...document.querySelectorAll('.fkm-edit-labels-modal button')].find(b => b.textContent === 'Done').click(); await wait(300);")
            time.sleep(0.5)
            check("…and the board shows all notes again", len(card_order()) == 3, card_order())
            linked_notes_check()
            tall_board_check()
            ob.js("window.__fkmBoard.detach();")

        print("Archive and reminders")
        # An imported archived note: Keep Importer writes the tag on a line of its own.
        open_note("archive", "Some text\n\n #archived\n\nmore")
        labels = ob.js("return [...window.__tcLeaf.view.containerEl.querySelectorAll('.view-actions .clickable-icon')].map(b => b.getAttribute('aria-label'));")
        order = [l for l in labels if l in ("Undo", "Redo", "Pin", "Unpin", "Remind me", "Colour", "Archive", "Unarchive")]
        check("top bar: Undo, Redo, Pin, Remind me, Colour, Archive (the tag counts as archived)",
              order == ["Undo", "Redo", "Pin", "Remind me", "Colour", "Unarchive"], labels)
        click_archive = PRELUDE + "window.__tcLeaf.view.containerEl.querySelector('.fkm-archive-button').click(); await wait(700);"
        ob.js(click_archive)
        check("unarchiving removes the #archived line", text() == "Some text\n\n\nmore", repr(text()))
        ob.js(click_archive)
        check("archiving sets keep_archived", frontmatter("archive").get("keep_archived") is True, frontmatter("archive"))
        undo_link = ob.js(PRELUDE + """
            const a = [...document.querySelectorAll('.notice a')].filter(a => a.textContent === 'Undo').pop();
            if (!a) return false; a.click(); await wait(700); return true;""")
        check("…and \"Undo\" in the notice unarchives it", undo_link and "keep_archived" not in frontmatter("archive"), frontmatter("archive"))
        click_pin = PRELUDE + "window.__tcLeaf.view.containerEl.querySelector('.fkm-pin-button').click(); await wait(700);"
        last_notice = "return [...document.querySelectorAll('.notice')].map(n => n.textContent).pop() ?? null;"
        click_undo = PRELUDE + """const a = [...document.querySelectorAll('.notice a')].filter(a => a.textContent === 'Undo').pop();
            if (!a) return false; a.click(); await wait(700); return true;"""
        state = lambda: {k: frontmatter("archive").get(k) for k in ("keep_pinned", "keep_archived")}
        ob.js(click_pin)
        ob.js(click_archive)
        check("archiving a pinned note unpins it, like Keep", (state(), ob.js(last_notice)) == ({"keep_pinned": None, "keep_archived": True}, "Note unpinned and archived. Undo"), (state(), ob.js(last_notice)))
        ob.js(click_undo)
        check("…and Undo brings it back pinned", state() == {"keep_pinned": True, "keep_archived": None}, state())
        ob.js(click_archive)
        ob.js(click_pin)
        check("pinning an archived note unarchives it, like Keep", (state(), ob.js(last_notice)) == ({"keep_pinned": True, "keep_archived": None}, "Note unarchived and pinned. Undo"), (state(), ob.js(last_notice)))
        ob.js(click_undo)
        check("…and Undo puts it back in the archive, unpinned", state() == {"keep_pinned": None, "keep_archived": True}, state())
        ob.js(click_archive)

        ob.js(PRELUDE + "window.__tcLeaf.view.containerEl.querySelector('.fkm-reminder-button').click(); await wait(400);")
        picks = ob.js("return [...document.querySelectorAll('.fkm-reminder-modal .fkm-reminder-pick span:first-child')].map(s => s.textContent);")
        check("the bell opens Keep's quick picks", "Tomorrow" in picks and "Next week" in picks, picks)
        ob.js(PRELUDE + """
            [...document.querySelectorAll('.fkm-reminder-modal .fkm-reminder-pick')].find(b => b.textContent.startsWith('Tomorrow')).click();
            await wait(700);""")
        tomorrow = ob.js("return moment().add(1, 'day').format('YYYY-MM-DD') + 'T08:00';")
        check("\"Tomorrow\" sets the reminder to 8:00 tomorrow", frontmatter("archive").get("keep_reminder") == tomorrow, frontmatter("archive"))
        check("…and the bell shows it", ob.js("return window.__tcLeaf.view.containerEl.querySelector('.fkm-reminder-button').classList.contains('has-reminder');"))

        fired = ob.js(PRELUDE + """
            const plugin = app.plugins.plugins["full-keep-mode"];
            const shown = [];
            const RealNotification = window.Notification;
            window.Notification = class { constructor(title, o) { shown.push(title + ': ' + o.body); } static permission = 'granted'; };
            try {
                const f = app.vault.getAbstractFileByPath(FOLDER + '/archive.md');
                await app.fileManager.processFrontMatter(f, fm => { fm.keep_reminder = moment().subtract(1, 'minute').format('YYYY-MM-DDTHH:mm'); });
                await wait(500);
                // The plugin's own check (every 20 s) may have fired it meanwhile: start clean.
                shown.length = 0;
                document.querySelectorAll('.notice').forEach(n => { if (n.textContent.includes('archive')) n.remove(); });
                delete plugin.settings.firedReminders[f.path];
                const notices = () => [...document.querySelectorAll('.notice')].filter(n => n.textContent.includes('Reminder') && n.textContent.includes('archive')).length;
                const before = notices();
                await plugin.checkReminders();
                const first = notices() - before;
                await plugin.checkReminders();
                const second = notices() - before;
                document.querySelectorAll('.notice').forEach(n => { if (n.textContent.includes('archive')) n.remove(); });
                await plugin.setReminder(f, null);
                return { first, second, shown };
            } finally { window.Notification = RealNotification; }""")
        check("a due reminder pops up once, with a system notification", fired["first"] == 1 and fired["second"] == 1 and fired["shown"] == ["Reminder: archive"], fired)

        print("Command and header buttons")
        open_note("command", HEAD + "- [ ] A\n- [ ] B\n- [ ] C\n- [ ] D")
        click_checkbox("C")
        labels = ob.js("return [...window.__tcLeaf.view.containerEl.querySelectorAll('.view-actions .clickable-icon')].map(b => b.getAttribute('aria-label'));")
        check("Undo and Redo buttons in the note's top bar", "Undo" in labels and "Redo" in labels, labels)
        ob.js(PRELUDE + "window.__tcLeaf.view.containerEl.querySelector('.fkm-undo-button').click(); await wait(400);")
        check("the Undo button undoes", body() == "- [ ] A\n- [ ] B\n- [ ] C\n- [ ] D", body())

        print("Updating the plugin")
        menus = ob.js(PRELUDE + """for (let i = 0; i < 2; i++) {
                await app.plugins.disablePlugin('full-keep-mode'); await app.plugins.enablePlugin('full-keep-mode'); await wait(1500);
            }
            return app.workspace.getLeavesOfType('full-keep-mode-labels').length;""")
        check("reloaded (as by an update), the plugin keeps one side menu", menus == 1, menus)

    finally:
        ob.js(PRELUDE + """
        const plugin = app.plugins.plugins["full-keep-mode"];
        if (window.__tcSaved) { Object.assign(plugin.settings, JSON.parse(window.__tcSaved)); delete window.__tcSaved; plugin.refreshEditors(); }
        for (const l of app.workspace.getLeavesOfType("markdown")) if (l.view.file?.path?.startsWith(FOLDER + "/")) l.detach();
        const folder = app.vault.getAbstractFileByPath(FOLDER);
        // Trash the notes one by one first: Bases misses notes trashed along with their folder
        // and would keep showing them on the board.
        if (folder) {
            for (const f of [...folder.children]) await app.vault.trash(f, true);
            await app.vault.trash(folder, true);
        }
        document.querySelectorAll(".modal-container[data-tc-hidden]").forEach(m => { m.style.visibility = ""; delete m.dataset.tcHidden; });
        """)

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
