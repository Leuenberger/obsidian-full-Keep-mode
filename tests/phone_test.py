#!/usr/bin/env python3
"""
Phone checks for Full Keep Mode, in a running Obsidian (debugging port 9222, see
live_test.py) switched to its phone layout: Keep's measures, the cursor, "Select All",
taps on the checkbox and next to it, and swiping items sideways.

    python tests/phone_test.py      (switches Obsidian to the phone layout and back)
"""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import live_test as lt  # noqa: E402  (its connection and check())

ob = lt.ob
F = "Full Keep Mode phone tests"
TEXT = "---\nkeep_color: blue\n---\n- [ ] Top one\n\t- [ ] Sub one\n\t\tsecond line\n\t- [ ] Sub two\n- [ ] Top two\n"
PRE = "const wait = ms => new Promise(r => setTimeout(r, ms));\n"
PATH = F + "/Phone.md"
# The editor of the pop-up showing the test note - never just "the pop-up's editor", which
# can be showing one of the user's notes (a test once overwrote a real note that way).
CM = PRE + f"""const cm = (() => {{
    const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].find(m => m.leaf?.view?.file?.path === {json.dumps(PATH)});
    if (!m) throw new Error('The test note is not open in a pop-up: stopping, so that no other note is touched.');
    return m.leaf.view.editor.cm;
}})();
"""


def js(code):
    return ob.js(code)


def phone_layout(on):
    ob.call("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=3, mobile=True)
    if js("return document.body.hasClass('emulate-mobile');") != on:
        js(f"setTimeout(() => app.emulateMobile({json.dumps(on)}), 100); return 1;")
    elif on:
        ob.call("Page.reload")  # the phone layout starts with a phone-sized window
    for _ in range(60):
        time.sleep(1)
        try:
            if js("return !!app.plugins?.plugins?.['full-keep-mode'] && app.workspace.layoutReady;"):
                break
        except RuntimeError:
            pass
    time.sleep(3)
    if not on:
        ob.call("Emulation.clearDeviceMetricsOverride")
    # A covered window doesn't draw and its timers slow down: keep it going.
    js("""const wc = require("@electron/remote").getCurrentWebContents(); wc.setBackgroundThrottling(!""" + json.dumps(on) + """);
        wc.invalidate(); try { await wc.capturePage(); } catch {} return 1;""")


def reset():
    js(CM + f"cm.dispatch({{ changes: {{ from: 0, to: cm.state.doc.length, insert: {json.dumps(TEXT)} }} }}); cm.contentDOM.blur(); await wait(700);")


def body():
    return js(CM + "return cm.state.doc.toString();").split("---\n")[-1]


def tap(p):
    ob.call("Input.dispatchTouchEvent", type="touchStart", touchPoints=[{"x": p["x"], "y": p["y"]}])
    ob.call("Input.dispatchTouchEvent", type="touchEnd", touchPoints=[])
    time.sleep(0.8)


def finger_drag_check():
    """A card held and dragged far down a tall board: the board scrolls along under the finger. (The
    cards left behind aren't drawn any more; the one the finger began on must stay: a touch
    ends with what it began on.)"""
    # (The tests before leave their note open, on a phone over the whole screen.)
    js(PRE + "[...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].forEach(m => m.close()); await wait(500); document.querySelectorAll('.modal-container').forEach(m => m.remove()); return 1;")
    lt.open_board({f"Card F{i}": 500 - i for i in range(10, 90)})
    js(PRE + """const F = '%s'; for (const f of app.vault.getAbstractFileByPath(F).children.filter(f => /^Card F/.test(f.name))) await app.vault.append(f, 'More of its text\\n'.repeat(3 + f.basename.length + f.stat.ctime %% 5)); await wait(2000);""" % lt.FOLDER)
    try:
        ob.call("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=1)
        at = js(PRE + """const el = window.__fkmBoard.view.containerEl.querySelector('.fkm-board'); el.scrollTop = 0; await wait(400);
            const r = [...el.querySelectorAll('.fkm-card')].find(c => c.dataset.path.endsWith('/Card F10.md')).querySelector('.fkm-card-text').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 8, bottom: Math.min(el.getBoundingClientRect().bottom, innerHeight) };""")
        touch = lambda kind, y: ob.call("Input.dispatchTouchEvent", type=kind, touchPoints=[] if kind == "touchEnd" else [{"x": at["x"], "y": y}])
        scrolled = "return window.__fkmBoard.view.containerEl.querySelector('.fkm-board').scrollTop;"
        touch("touchStart", at["y"])
        time.sleep(0.6)
        far, end = 0, time.time() + 15
        for k in range(200):
            touch("touchMove", at["bottom"] - 6 - k % 2)
            time.sleep(0.05)
            far = js(scrolled)
            if far > 4500 or time.time() > end:
                break
        touch("touchMove", at["bottom"] - 300)
        time.sleep(0.4)
        stopped = js(scrolled)
        time.sleep(0.4)
        target = js(f"return document.elementFromPoint({at['x']}, {at['bottom'] - 300})?.closest('.fkm-card')?.dataset.path ?? null;")
        still = js(scrolled) == stopped
        touch("touchEnd", 0)
        time.sleep(1.5)
        order = js(PRE + f"""const f = p => app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(p) ?? {{}})?.frontmatter?.keep_order ?? null;
            return {{ card: f('{lt.FOLDER}/Card F10.md'), target: {json.dumps(target)} && f({json.dumps(target)}), ghosts: document.querySelectorAll('.fkm-drag-ghost').length }};""")
        lt.check("a card held and dragged far down a tall board follows the finger and lands there",
                 far > 3500 and still and target and order["ghosts"] == 0 and order["card"] != 490 and abs(order["card"] - order["target"]) <= 1, (far, still, order))
    finally:
        ob.call("Emulation.setTouchEmulationEnabled", enabled=False)
        js(PRE + """window.__fkmBoard.detach(); const d = app.vault.getAbstractFileByPath('%s'); for (const f of [...d.children]) await app.vault.trash(f, true); await app.vault.trash(d, true); await wait(500);""" % lt.FOLDER)


def swipe(text, dx, hold=0, dy=2):
    """Touches as the phone sends them, sideways over an item."""
    return js(CM + f"""const l = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes({json.dumps(text)}));
        const r = l.getBoundingClientRect(); const x0 = r.left + r.width * 0.6, y0 = r.top + r.height - 8;
        const ev = (type, x, y) => {{ const t = new Touch({{ identifier: 1, target: l, clientX: x, clientY: y }});
            l.dispatchEvent(new TouchEvent(type, {{ touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true }})); }};
        ev('touchstart', x0, y0);
        if ({hold}) await wait({hold});
        for (let k = 1; k <= 6; k++) {{ ev('touchmove', x0 + {dx} * k / 6, y0 + {dy} * k / 6); await wait(20); }}
        ev('touchend', x0 + {dx}, y0 + {dy}); await wait(400);
        return cm.state.doc.toString().split('---\\n').pop();""")


# ----- the screen's edges: nothing wider than the screen, text clear of curved sides -------

WIDE = F + "/Wide.md"
LONG = "https://www.example.com/blog/a-very-long-path-segment-that-does-not-break/and-more?query=parameters&and=more"
WORD = "Averyveryverylongwordwithoutanyspacesatallthatcannotbreakanywhereunlessforcedtodoso"
WIDE_TEXT = "\n".join([
    "---", f'keep_title: "Title {WORD}"', "tags:", "  - a-very-long-label-name-without-any-spaces-in-it-at-all",
    "  - second", "  - third", "  - fourth", "---",
    "Plain line",
    "A bare link " + LONG,
    "A link [with text](" + LONG + ") here",
    "A long word " + WORD,
    "`inline code " + "a" * 80 + "`",
    "# Heading " + WORD,
    "> quote " + LONG,
    "",
    "- [ ] item " + LONG,
    "\tsecond line " + LONG,
    "\t- [ ] sub-item " + WORD,
    "- [x] ticked " + LONG,
    "- bullet " + LONG,
    "1. numbered " + LONG,
    "",
    "![[wide.svg]]",
    "",
    "![[Other]]",
    "",
    "![[t.base]]",
    "",
    "Above the table",
    "",
    "| a | table | with | many | columns | that | is | wider | than | a | phone | screen | for | sure |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    "| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 |",
    "",
    "Below the table",
    "",
    "```", "code " + "b" * 90, "```",
    "Last line", "",
])
# Where letters are (not spaces: a space at the end of a wrapped line hangs past it unseen).
GLYPHS = r"""const glyphs = (n, each) => { const t = n.textContent, g = document.createRange();
    for (let i = 0; i < t.length; i++) { if (/\s/.test(t[i])) continue; g.setStart(n, i); g.setEnd(n, i + 1);
        for (const q of g.getClientRects()) if (q.width) each(q); } };
"""
# The test note's pop-up (never another one) and its blocks, scrolled through (CodeMirror only
# draws what's near the screen): what reaches past the screen's usable width (things inside a
# box that scrolls sideways itself, like a table's cells, count as that box), and how close
# text comes to its sides. The usable width ends at a notch; a phone's scrollbar lies over the
# page, a computer's takes room: what's left of it is the scroller's clientWidth.
EDGE_REPORT = PRE + GLYPHS + """const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].find(m => m.modalEl.isConnected && m.leaf?.view?.file?.path === __PATH__);
if (!m) throw new Error('The test note is not open in a pop-up.');
await wait(800);
const cm = m.leaf.view.editor.cm, sc = cm.scrollDOM, W = innerWidth;
const inset = side => parseFloat(getComputedStyle(document.body).getPropertyValue('--safe-area-inset-' + side)) || 0;
const box = sc.getBoundingClientRect();
const L = Math.max(box.left, inset('left')), R = Math.min(box.left + sc.clientWidth, W - inset('right'));
const out = { past: [], textL: Infinity, textR: Infinity, firstText: null, scroll: 0 };
const scrollsItself = el => { for (let p = el.parentElement; p && p !== sc; p = p.parentElement) { const x = getComputedStyle(p).overflowX; if (x === 'auto' || x === 'scroll' || x === 'hidden') return p; } return null; };
const check = root => {
    for (const el of [root, ...root.querySelectorAll('*')]) {
        const q = el.getBoundingClientRect(); if (!q.width || !q.height) continue;
        const clip = el === root ? null : scrollsItself(el); const c = clip ? clip.getBoundingClientRect() : q;
        const left = Math.max(q.left, c.left), right = Math.min(q.right, c.right);
        if (left < L - 0.5 || right > R + 0.5) out.past.push(String(el.className?.baseVal ?? el.className).split(' ')[0] + ' ' + Math.round(left - L) + '/' + Math.round(R - right));
    }
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
        if (!n.textContent.trim() || scrollsItself(n.parentElement) || n.parentElement.closest('.bases-embed')) continue;
        glyphs(n, q => { out.textL = Math.min(out.textL, q.left - L); out.textR = Math.min(out.textR, R - q.right); });
    }
};
for (let y = 0; y < sc.scrollHeight; y += sc.clientHeight * 0.6) {
    sc.scrollTop = y; await wait(200);
    for (const b of cm.contentDOM.children) { const r = b.getBoundingClientRect(); if (r.bottom > box.top && r.top < box.bottom) check(b); }
    out.scroll = Math.max(out.scroll, sc.scrollWidth - sc.clientWidth);
}
sc.scrollTop = 0; await wait(200);
for (const el of m.modalEl.querySelectorAll('.fkm-title, .fkm-note-footer')) check(el);
const plain = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent === 'Plain line');
if (plain) { let first = Infinity; glyphs(plain.firstChild, q => { first = Math.min(first, q.left); }); out.firstText = Math.round(first - L); }
out.past = [...new Set(out.past)].slice(0, 8); out.textL = Math.round(out.textL); out.textR = Math.round(out.textR);
return out;"""
BOARD_REPORT = PRE + GLYPHS + """await wait(600);
const b = [...app.plugins.plugins['full-keep-mode'].boards].find(b => b.boardEl.isShown());
const box = b.boardEl.getBoundingClientRect(), L = box.left, R = box.left + b.boardEl.clientWidth;
let textL = Infinity, textR = Infinity, cardL = Infinity, cardR = Infinity;
for (const c of b.boardEl.querySelectorAll('.fkm-board-columns .fkm-card')) {
    const r = c.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) continue;
    cardL = Math.min(cardL, r.left - L); cardR = Math.min(cardR, R - r.right);
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) glyphs(n, q => { textL = Math.min(textL, q.left - L); textR = Math.min(textR, R - q.right); });
}
return { textL: Math.round(textL), textR: Math.round(textR), cardL: Math.round(cardL), cardR: Math.round(cardR), scroll: b.boardEl.scrollWidth - b.boardEl.clientWidth };"""


def size(width, height, inset=0):
    ob.call("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=3, mobile=True)
    js(f"""document.body.style.setProperty('--safe-area-inset-left', '{inset}px');
        document.body.style.setProperty('--safe-area-inset-right', '{inset}px'); return 1;""")
    time.sleep(1)


def edges():
    print("The screen's edges (phones whose sides curve, notches turned sideways)")
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="120"><rect width="2000" height="120" fill="#c33"/></svg>'
    js(PRE + f"""const F = {json.dumps(F)};
        if (!app.vault.getAbstractFileByPath(F)) await app.vault.createFolder(F);
        const put = async (p, t) => {{ const f = app.vault.getAbstractFileByPath(p); if (f) await app.vault.modify(f, t); else await app.vault.create(p, t); }};
        await put(F + "/wide.svg", {json.dumps(svg)}); await put(F + "/Other.md", {json.dumps("Embedded note " + LONG + chr(10))});
        await put(F + "/t.base", "views:\\n  - type: table\\n    name: Table\\n"); await put({json.dumps(WIDE)}, {json.dumps(WIDE_TEXT)});
        document.querySelectorAll(".modal-container").forEach(m => m.remove()); return 1;""")
    report = EDGE_REPORT.replace("__PATH__", json.dumps(WIDE))
    widths = [(320, 640), (360, 780), (390, 844), (412, 869), (430, 932)]
    try:
        for ios, margin, board_text in [(True, 16, 17), (False, 24, 24)]:
            phone = "iPhone" if ios else "other phones"
            js(PRE + f"""[...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].forEach(m => m.close()); await wait(400); document.querySelectorAll('.modal-container').forEach(m => m.remove()); document.body.toggleClass('fkm-ios', {json.dumps(ios)}); return 1;""")
            size(300, 600)
            boards = {w: js(BOARD_REPORT) for w, h in widths if size(w, h) is None}
            lt.check(f"{phone}: the board fits the screen at every width, cards' text {board_text} px or more from the sides",
                     all(b["scroll"] <= 0 and b["textL"] >= board_text - 1 and b["textR"] >= board_text - 1 and min(b["cardL"], b["cardR"]) >= 0 for b in boards.values()), boards)
            js(PRE + f"""await app.plugins.plugins["full-keep-mode"].openNoteOnBoard(app.vault.getAbstractFileByPath({json.dumps(WIDE)})); await wait(2500); return 1;""")
            notes = {w: js(report) for w, h in widths if size(w, h) is None}
            lt.check(f"{phone}: links, long words, code, checklists, images, embeds and tables never reach past the screen",
                     all(not n["past"] and n["scroll"] <= 0 for n in notes.values()), {w: (n["past"], n["scroll"]) for w, n in notes.items()})
            lt.check(f"{phone}: the note's text starts {margin} px from the edge and keeps {margin} px clear of both sides",
                     all(n["firstText"] == margin and n["textL"] >= margin - 1 and n["textR"] >= margin - 1 for n in notes.values()),
                     {w: (n["firstText"], n["textL"], n["textR"]) for w, n in notes.items()})
        # A sideways swipe next to a table (the widest thing in a note) moves nothing.
        size(412, 869)
        p = js(PRE + f"""const m = [...app.plugins.plugins['full-keep-mode'].openNotes].find(m => m.modalEl.isConnected && m.leaf?.view?.file?.path === {json.dumps(WIDE)});
            const editor = m.leaf.view.editor, cm = editor.cm; const line = editor.getValue().split('\\n').indexOf('Below the table');
            editor.scrollIntoView({{ from: {{ line, ch: 0 }}, to: {{ line, ch: 0 }} }}, true); await wait(600);
            const l = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent === 'Below the table'); const r = l.getBoundingClientRect();
            return {{ x: r.left + 60, y: r.top + r.height / 2, table: !!cm.contentDOM.querySelector('.cm-table-widget') }};""")
        where = f"""const m = [...app.plugins.plugins['full-keep-mode'].openNotes].find(m => m.modalEl.isConnected && m.leaf?.view?.file?.path === {json.dumps(WIDE)});
            const cm = m.leaf.view.editor.cm; return [cm.scrollDOM.scrollLeft, m.modalEl.scrollLeft, document.scrollingElement.scrollLeft, Math.round(cm.contentDOM.getBoundingClientRect().left)];"""
        before = js(where)
        ob.call("Input.synthesizeScrollGesture", x=p["x"], y=p["y"], xDistance=-200, yDistance=0, gestureSourceType="touch", speed=800)
        time.sleep(0.6)
        after = js(where)
        lt.check("a sideways swipe in a note (with a table drawn) doesn't move the note", p["table"] and before == after, (p, before, after))
        # Turned sideways, with a notch on either side: everything clear of it.
        size(844, 390, 47)
        n = js(report)
        bars = js("""const m = [...document.querySelectorAll('.fkm-note-modal')].find(m => m.isShown()); const W = innerWidth;
            return [...m.querySelectorAll('.fkm-back-button, .view-actions > *, .fkm-bottom-button')].filter(e => e.getBoundingClientRect().width)
                .map(e => { const r = e.getBoundingClientRect(); return Math.round(Math.min(r.left, W - r.right)); });""")
        lt.check("turned sideways: text, back arrow and buttons stay clear of a notch",
                 not n["past"] and n["textL"] >= 0 and n["textR"] >= 0 and bars and min(bars) >= 47, (n, bars))
    finally:
        js(PRE + """[...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].forEach(m => m.close()); await wait(400); document.querySelectorAll('.modal-container').forEach(m => m.remove());
            document.body.style.removeProperty('--safe-area-inset-left'); document.body.style.removeProperty('--safe-area-inset-right');
            app.plugins.plugins['full-keep-mode'].applyBodyClasses(); return 1;""")
        size(390, 844)


def keyboard():
    """The keyboard, as the phone's app tells of it: its height at once, a class while it moves."""
    print("The keyboard")
    reset()
    js(PRE + """document.body.style.setProperty('--safe-area-inset-bottom', '34px'); await wait(500); return 1;""")
    js(CM + """cm.dispatch({ changes: { from: cm.state.doc.length, insert: Array.from({ length: 30 }, (_, i) => '- [ ] More ' + i).join('\\n') } }); await wait(400);
        cm.scrollDOM.scrollTop = 0; await wait(200); cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.toString().indexOf('More 12') + 7 } }); await wait(200); return 1;""")
    seen = PRE + """const m = [...document.querySelectorAll('.fkm-note-modal')].find(m => m.isShown()); const of = s => [...m.querySelectorAll(s)].find(e => !e.closest('.fkm-waiting')).getBoundingClientRect();
        const see = () => { const b = of('.fkm-bottom-bar'), first = of('.fkm-bottom-button'); return { bar: Math.round(b.top), buttons: Math.round(first.bottom), text: Math.round(of('.cm-scroller').bottom), note: Math.round(m.getBoundingClientRect().bottom) }; };
        const keyboard = async (height, during) => { document.body.addClass('keyboard-animating'); document.documentElement.style.setProperty('--keyboard-height', height + 'px');
            const path = []; const t0 = performance.now(); while (performance.now() - t0 < 420) { await new Promise(r => requestAnimationFrame(r)); path.push(see().bar); }
            document.body.removeClass('keyboard-animating'); await wait(250); return path; };
        """
    for _ in range(3):  # (a busy computer that draws hardly any frames says nothing about jumps)
        got = js(seen + """const out = { closed: see() }; out.up = await keyboard(336); out.open = see();
        const cur = m.querySelector('.fkm-current').getBoundingClientRect(); out.cursor = [Math.round(cur.top), Math.round(cur.bottom)]; out.down = await keyboard(0); out.again = see(); return out;""")
        if min(len(got["up"]), len(got["down"])) >= 12:
            break
    js("document.body.style.removeProperty('--safe-area-inset-bottom'); document.documentElement.style.removeProperty('--keyboard-height'); return 1;")
    closed, opened = got["closed"], got["open"]
    lt.check("the bottom bar's buttons stand above the phone's own bar, the note's colour reaches the edge", closed["note"] == 844 and closed["buttons"] <= 844 - 34, closed)
    lt.check("with the keyboard: the bar right above it, the text ends at the bar, the note's colour goes on behind the keyboard",
             opened["note"] == 844 and opened["text"] == opened["bar"] and 0 <= 844 - 336 - opened["buttons"] <= 10, opened)
    lt.check("…and the cursor is in sight", 100 < got["cursor"][0] and got["cursor"][1] <= opened["bar"], got["cursor"])
    steps = lambda path: len({p for p in path if min(path) < p < max(path)})
    lt.check("the bar moves with the keyboard, up and down, without a jump", steps(got["up"]) >= 3 and steps(got["down"]) >= 3 and got["again"] == closed, got)


def native_buttons():
    """Obsidian 1.16's native interface: it hides the page's own title-bar buttons. The rules are
    those of its styles, so that an older Obsidian can be tested with them too."""
    print("Obsidian 1.16's native interface")
    had = js("return document.body.hasClass('has-native-chrome');")
    js("""const css = document.head.createEl('style', { attr: { id: 'fkm-test-native' } });
        css.textContent = `body.has-native-chrome.is-phone .view-header .view-actions { visibility: hidden }
            body.has-native-chrome.is-phone:not(.is-android) .view-header .view-actions { min-width: var(--native-header-actions-width) }
            body.has-native-chrome.is-phone.is-android { --view-header-height: 64px }
            body.has-native-chrome.is-phone.is-android .view-header .view-actions { position: absolute; inset-inline-end: 4px }`;
        document.head.prepend(css); document.body.addClass('has-native-chrome'); return 1;""")
    for android in (False, True):
        js(f"document.body.toggleClass('is-android', {json.dumps(android)}); return 1;")
        got = js("""const m = [...document.querySelectorAll('.fkm-note-modal')].find(m => m.isShown()); const back = m.querySelector('.fkm-back-button').getBoundingClientRect();
            return [...m.querySelectorAll('.fkm-pin-button, .fkm-reminder-button, .fkm-archive-button')].filter(b => !b.closest('.fkm-waiting')).map(b => { const r = b.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
                return [getComputedStyle(b).visibility, b.contains(document.elementFromPoint(x, y)), Math.abs(y - back.top - back.height / 2) < 6]; });""")
        lt.check(f"{'Android' if android else 'iPhone'}: pin, reminder and archive are there in the pop-up, and can be tapped",
                 got == [["visible", True, True]] * 3, got)
    js("document.body.removeClass('is-android'); return 1;")
    if js("return typeof app.nativeChrome?.getViewActions === 'function';"):  # (1.16)
        got = js(PRE + f"""const native = app.nativeChrome; const p = app.plugins.plugins['full-keep-mode'];
            const board = [...p.boards].find(b => b.boardEl.isShown())?.leafOf(); app.workspace.setActiveLeaf(board); await wait(300);
            const out = {{ board: native.getViewActions(null)?.hidden, sidebar: !!native.getViewActions('left')?.hidden }};
            const leaf = app.workspace.getLeaf('tab'); await leaf.openFile(app.vault.getFileByPath({json.dumps(PATH)})); await wait(800);
            out.note = !!native.getViewActions(null)?.hidden; out.undo = getComputedStyle(leaf.view.containerEl.querySelector('.fkm-undo-button')).display;
            leaf.detach(); app.workspace.setActiveLeaf(board); await wait(300); return out;""")
        lt.check("no button of Obsidian's over the board's search bar; in a note's tab they're all there, without undo and redo",
                 got == {"board": True, "sidebar": False, "note": False, "undo": "none"}, got)
    js(f"document.getElementById('fkm-test-native').remove(); document.body.toggleClass('has-native-chrome', {json.dumps(had)}); return 1;")


def main():
    phone_layout(True)
    try:
        # The board's top, like Keep's app: its rounded search bar right under the status bar.
        bar = None
        for _ in range(20):
            bar = js("""const b = [...app.plugins.plugins['full-keep-mode'].boards].find(b => b.boardEl.isShown());
                const el = b?.boardEl.querySelector('.fkm-board-bar'); if (!el) return null;
                const header = b.boardEl.closest('.workspace-leaf-content').querySelector(':scope > .view-header');
                const safe = parseFloat(getComputedStyle(document.body).getPropertyValue('--safe-area-inset-top')) || 0;
                const r = el.getBoundingClientRect();
                return { obsidianHeader: header ? getComputedStyle(header).display : null, top: Math.round(r.top - safe), height: Math.round(r.height),
                         radius: getComputedStyle(el).borderRadius, heading: getComputedStyle(el.querySelector('.fkm-board-heading')).display };""")
            if bar:
                break
            time.sleep(0.5)
        lt.check("the board's top is Keep's rounded search bar, right under the status bar (no Obsidian title bar)",
                 bar == {"obsidianHeader": "none", "top": 8, "height": 48, "radius": "24px", "heading": "none"}, bar)
        js(PRE + f"""const F = {json.dumps(F)};
            if (!app.vault.getAbstractFileByPath(F)) await app.vault.createFolder(F);
            const p = F + "/Phone.md"; let f = app.vault.getAbstractFileByPath(p);
            if (f) await app.vault.modify(f, {json.dumps(TEXT)}); else f = await app.vault.create(p, {json.dumps(TEXT)});
            document.querySelectorAll(".modal-container").forEach(m => m.remove());
            await app.plugins.plugins["full-keep-mode"].openNoteOnBoard(f); await wait(2500);""")
        lt.check("the note opens in the phone pop-up", js("return document.body.hasClass('is-phone') && !!document.querySelector('.fkm-note-modal .cm-line');"))
        reset()
        got = lt.popup_wraps()
        lt.check("a note opened in the pop-up: wrapped lines start under the item's text right away (also when the items above are ticked)",
                 got == {"Wed": 0, "Setup": 0}, got)

        print("Keep's measures")
        m = js(CM + """const modal = document.querySelector('.fkm-note-modal');
            const T = modal.querySelector('.fkm-title, .inline-title:not([style*="none"])').getBoundingClientRect().left;
            const textX = l => { const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n;
                while ((n = w.nextNode())) { if (n.parentElement.closest('.fkm-prefix')) continue; const i = n.textContent.search(/\\S/); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect(); } };
            const r1 = n => Math.round(n);
            return [...cm.contentDOM.querySelectorAll('.cm-line.fkm-task, .cm-line.fkm-extra')].map(l => {
                const b = l.querySelector('input')?.getBoundingClientRect(); const g = l.querySelector('.fkm-grip')?.getBoundingClientRect(); const x = textX(l);
                return { box: b ? r1(b.left - T) : null, size: b ? r1(b.width) : null, grip: g ? r1(g.left + g.width / 2 - T) : null, level: g ? g.top + g.height / 2 - b.top - b.height / 2 : 0, text: r1(x.left - T), top: x.top }; });""")
        lt.check("checkbox 18 px at 35, text at 76, grip at 14, like Keep's iPhone app",
                 (m[0]["box"], m[0]["size"], m[0]["text"], m[0]["grip"]) == (35, 18, 76, 14), m[0])
        lt.check("a sub-item 30 px further in, its grip below the parent's checkbox",
                 (m[1]["box"], m[1]["text"], m[1]["grip"]) == (65, 106, 44), m[1])
        lt.check("the handles are level with the checkboxes (within half a pixel)", all(abs(line["level"]) <= 0.51 for line in m), m)
        lt.check("a sub-item's second line starts under its text", m[2]["text"] == m[1]["text"], m[2])
        lt.check("items 35 px apart", round(m[4]["top"] - m[3]["top"]) == 35, (m[3]["top"], m[4]["top"]))

        print("Cursor and selecting")
        r = js(CM + """const out = {};
            out.textFirst = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-task, .cm-line.fkm-extra')].every(l => {
                const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n;
                while ((n = w.nextNode())) { if (n.parentElement.closest('.fkm-prefix, .fkm-extra-spacer, .fkm-gap')) continue; return /\\S/.test(n.textContent[0]); } return true; });
            out.editable = [...cm.contentDOM.querySelectorAll('.fkm-prefix')].some(p => p.isContentEditable);
            const d = cm.state.doc.toString(); const sub = cm.state.doc.line(d.split('\\n').indexOf('\\t- [ ] Sub one') + 1);
            out.cursor = [0, 1, 3, 6, 7].map(o => { cm.dispatch({ selection: { anchor: sub.from + o } }); const h = cm.state.selection.main.head; return d.slice(h, h + 3); });
            return out;""")
        lt.check("nothing in front of an item's text is text (indent, grip, checkbox), but the one space after the checkbox", r["textFirst"] and not r["editable"], r)
        lt.check("a cursor anywhere in front of an item's text goes to its text", r["cursor"] == ["Sub"] * 5, r["cursor"])

        def select_all(how, at="Sub one"):
            return js(CM + f"""cm.focus(); const d = cm.state.doc.toString();
                cm.dispatch({{ selection: {{ anchor: d.indexOf({json.dumps(at)}) + 2 }} }}); await wait(300);
                {how} await wait(400);
                const s = cm.state.selection.main; return cm.state.doc.sliceString(s.from, s.to);""")
        reset()
        lt.check("\"Select All\" in a sub-item selects its text (the page's own Select All)",
                 select_all("document.execCommand('selectAll');") == "Sub one\n\t\tsecond line")
        again = js(CM + "document.execCommand('selectAll'); await wait(400); const s = cm.state.selection.main; return cm.state.doc.sliceString(s.from, s.to);")
        lt.check("…also when the phone applies it again right after", again == "Sub one\n\t\tsecond line", repr(again))
        reset()
        untagged = select_all("cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } });")
        lt.check("…and when it comes without saying where from (Obsidian's own)", untagged == "Sub one\n\t\tsecond line", repr(untagged))
        reset()
        lt.check("…and in a top-level item, its text", select_all("document.execCommand('selectAll');", "Top two") == "Top two")
        reset()
        made = js(CM + """const d = cm.state.doc.toString();
            cm.dispatch({ selection: { anchor: d.indexOf('Sub one') + 2, head: d.indexOf('Top two') + 3 } });
            const s = cm.state.selection.main; return [s.from, s.to, d.indexOf('Sub one') + 2, d.indexOf('Top two') + 3];""")
        lt.check("a selection being made is left as it is", made[:2] == made[2:], made)

        # A long note: the editor draws only the part around the screen, and the phone's
        # Select All selects what's drawn (seen in a recording from an iPhone).
        long = "---\nkeep_color: blue\n---\n" + "".join(f"- [ ] Item {n}\n\t- [ ] Sub {n}\n\t\tsecond line {n}\n" for n in range(1, 301))
        r = js(CM + f"""cm.dispatch({{ changes: {{ from: 0, to: cm.state.doc.length, insert: {json.dumps(long)} }} }}); await wait(600);
            cm.focus(); const d = cm.state.doc.toString(); const at = d.indexOf("Sub 150") + 2;
            cm.dispatch({{ selection: {{ anchor: at }}, scrollIntoView: true }}); await wait(800);
            const drawn = !!cm.contentDOM.querySelector('.cm-gap') && cm.viewport.to < cm.state.doc.length;
            // As recorded on an iPhone: the selection the editor got from the phone's Select All
            // runs from the first drawn line to the end of the drawn part (Chrome reads the same
            // page selection as the whole note, so it's given as the editor received it).
            const first = cm.state.doc.lineAt(cm.viewport.from).from, last = cm.state.doc.lineAt(cm.viewport.to).to;
            cm.dispatch({{ selection: {{ anchor: first, head: last }}, userEvent: "select" }}); await wait(500);
            const s = cm.state.selection.main; return {{ drawn, text: cm.state.doc.sliceString(s.from, s.to) }};""")
        lt.check("…also in a long note, where only part of it is drawn", r["drawn"] and r["text"] == "Sub 150\n\t\tsecond line 150", r)
        reset()

        # Dragging a selection's handle down to the next lines is a swipe down too: it
        # mustn't put the keyboard away (that ends the selection).
        def drag_down(selected):
            return js(CM + f"""cm.focus(); const d = cm.state.doc.toString();
                cm.dispatch({{ selection: {json.dumps(selected)} ? {{ anchor: d.indexOf('Sub one'), head: d.indexOf('Sub one') + 3 }} : {{ anchor: d.indexOf('Sub one') + 2 }} }}); await wait(300);
                const l = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes('Sub one'));
                const r = l.getBoundingClientRect(); const x0 = r.left + 120, y0 = r.top + 10;
                const ev = (type, y) => {{ const t = new Touch({{ identifier: 2, target: l, clientX: x0 + 3, clientY: y }});
                    l.dispatchEvent(new TouchEvent(type, {{ touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true }})); }};
                ev('touchstart', y0);
                for (let k = 1; k <= 6; k++) {{ ev('touchmove', y0 + 12 * k); await wait(30); }}
                ev('touchend', y0 + 72); await wait(300);
                return {{ focused: cm.hasFocus, selected: !cm.state.selection.main.empty }};""")
        r = drag_down(True)
        lt.check("dragging a selection down doesn't put the keyboard away or end the selection", r == {"focused": True, "selected": True}, r)
        r = drag_down(False)
        lt.check("…while a swipe down without a selection does put the keyboard away", r["focused"] is False, r)
        reset()

        print("Taps")
        reset()
        def point(which):
            return js(CM + f"""const l = [...cm.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes('Sub one'));
                const box = l.querySelector('input').getBoundingClientRect();
                const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n, x = null;
                while ((n = w.nextNode())) {{ if (n.parentElement.closest('.fkm-prefix')) continue; const i = n.textContent.search(/\\S/); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); x = r.getBoundingClientRect().left; break; }}
                return {json.dumps(which)} === 'gap' ? {{ x: (box.right + x) / 2, y: box.top + box.height / 2 }} : {{ x: box.left + box.width / 2, y: box.top + box.height / 2 }};""")
        tap(point("gap"))
        lt.check("a tap between the checkbox and the text doesn't tick the item", "- [ ] Sub one" in body(), body())
        tap(point("box"))
        lt.check("a tap on the checkbox ticks it", "- [x] Sub one" in body(), body())

        # Keep's x on the item being edited: a tap deletes it, the keyboard stays.
        reset()
        xp = js(CM + """cm.focus(); const d = cm.state.doc.toString(); cm.dispatch({ selection: { anchor: d.indexOf('Sub two') + 2 } }); await wait(300);
            const vis = [...cm.contentDOM.querySelectorAll('.fkm-delete')].filter(e => getComputedStyle(e).visibility === 'visible');
            const r = vis[0]?.getBoundingClientRect(); return { n: vis.length, x: r && r.left + r.width / 2, y: r && r.top + r.height / 2, right: r && innerWidth - r.right };""")
        lt.check("the x shows on the item being edited, at the right", xp["n"] == 1 and xp["right"] < 40, xp)
        tap(xp)
        after = js(CM + "const d = cm.state.doc.toString(); return { text: d.slice(d.lastIndexOf('---') + 4), focused: cm.hasFocus };")
        lt.check("…a tap on it deletes the item, the keyboard stays", after == {"text": "- [ ] Top one\n\t- [ ] Sub one\n\t\tsecond line\n- [ ] Top two\n", "focused": True}, after)

        # The keyboard: Keep's bottom bar rises with it and stays usable right above it, the
        # top bar stays at the top. (The phone app says how high the keyboard is in --keyboard-height.)
        print("Keyboard")
        reset()
        def bars(before):
            return js(CM + before + """ await wait(500); const m = document.querySelector('.fkm-note-modal');
                const bar = m.querySelector('.fkm-bottom-bar'); // (its lowest part, clear of the phone's own bar, is behind the keyboard)
                const edge = parseFloat(getComputedStyle(document.body).getPropertyValue('--safe-area-inset-bottom')) || 0;
                return { top: Math.round(m.getBoundingClientRect().top), bar: Math.round(bar.getBoundingClientRect().bottom - edge), screen: innerHeight, edge };""")
        up = bars("cm.focus(); document.documentElement.style.setProperty('--keyboard-height', '300px');")
        lt.check("with the keyboard open, the bottom bar sits right above it", up["bar"] == up["screen"] - 300, up)
        lt.check("…and the note's top bar stays at the top", up["top"] == 0, up)
        down = bars("document.documentElement.style.removeProperty('--keyboard-height'); cm.contentDOM.blur();")
        lt.check("…and back at the bottom once the keyboard is put away", down["bar"] == down["screen"] - down["edge"] and down["top"] == 0, down)

        # Card titles on the board, as in Keep's iPhone app: 10.7 pt from the card's left edge.
        card = js(PRE + """const c = [...document.querySelectorAll('.fkm-board .fkm-card')].find(c => c.querySelector('.fkm-card-title'));
            const t = c.querySelector('.fkm-card-title'); const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); const n = w.nextNode();
            const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 1);
            return { left: Math.round((r.getBoundingClientRect().left - c.getBoundingClientRect().left) * 10) / 10, weight: getComputedStyle(t).fontWeight, color: getComputedStyle(t).color };""")
        lt.check("card titles 10.7 pt from the card's edge, medium weight, Keep's grey", 9.7 <= card["left"] <= 11.7 and card["weight"] == "500" and card["color"] in ("rgba(0, 0, 0, 0.71)", "rgb(255, 255, 255)"), card)

        # Enter three times at the end of an item with sub-items (as reported from an iPhone):
        # three new sub-items, nothing moves out a level or loses its checkbox.
        reset()
        js(CM + "cm.focus(); const d = cm.state.doc.toString(); cm.dispatch({ selection: { anchor: d.indexOf('Top one') + 7 } }); await wait(200);")
        for _ in range(3):
            ob.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, text="\r", unmodifiedText="\r")
            ob.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13)
            time.sleep(0.3)
        lt.check("Enter three times at the end of an item with sub-items: three new sub-items",
                 body() == "- [ ] Top one\n\t- [ ] \n\t- [ ] \n\t- [ ] \n\t- [ ] Sub one\n\t\tsecond line\n\t- [ ] Sub two\n- [ ] Top two\n", repr(body()))

        # An empty item: its line has no text, yet a tap puts the cursor in it (and shows the x).
        empty_note = "---" + chr(10) + "keep_color: blue" + chr(10) + "---" + chr(10) + "- [ ] Top one" + chr(10) + "- [ ] " + chr(10) + "- [ ] Top two" + chr(10)
        js(CM + "cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: " + json.dumps(empty_note) + " } }); cm.contentDOM.blur(); await wait(700);")
        def tap_empty(where):
            p = js(CM + f"""const l = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item')][1];
                const r = l.getBoundingClientRect(); const pre = l.querySelector('input').getBoundingClientRect();
                return {json.dumps(where)} === 'blank' ? {{ x: r.right - 80, y: r.bottom - 8 }} : {{ x: l.querySelector('input').getBoundingClientRect().right + 12, y: pre.top + pre.height / 2 }};""")
            js(CM + "cm.contentDOM.blur(); cm.dispatch({ selection: { anchor: 0 } }); await wait(300);")
            tap(p)
            return js(CM + """const h = cm.state.selection.main.head; const line = cm.state.doc.lineAt(h);
                const x = [...cm.contentDOM.querySelectorAll('.fkm-delete')].filter(e => getComputedStyle(e).visibility === 'visible').length;
                return { focused: cm.hasFocus, line: line.text, atEnd: h === line.to, x };""")
        r = tap_empty("blank")
        lt.check("a tap on an empty item puts the cursor in it, with its x", r == {"focused": True, "line": "- [ ] ", "atEnd": True, "x": 1}, r)
        r = tap_empty("space")
        lt.check("…also a tap in the gap next to its checkbox (no tick)", r == {"focused": True, "line": "- [ ] ", "atEnd": True, "x": 1}, r)
        # Long text wraps before the x, never under it.
        long_note = "---" + chr(10) + "keep_color: blue" + chr(10) + "---" + chr(10) + "- [ ] " + "a long item text " * 12 + chr(10) + chr(9) + "more " + "words here " * 10 + chr(10)
        js(CM + "cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: " + json.dumps(long_note) + " } }); cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.toString().indexOf('long') } }); await wait(500);")
        over = js(CM + """const line = cm.contentDOM.querySelector('.cm-line.fkm-item'); const x = line.querySelector('.fkm-delete').getBoundingClientRect();
            let overlap = false; for (const l of cm.contentDOM.querySelectorAll('.cm-line.fkm-item, .cm-line.fkm-extra')) {
                const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let n;
                while ((n = w.nextNode())) { if (n.parentElement.closest('.fkm-prefix, .fkm-delete')) continue; const r = document.createRange(); r.selectNodeContents(n);
                    for (const b of r.getClientRects()) if (b.right > x.left + 1 && b.top < x.bottom && b.bottom > x.top) overlap = true; } }
            return overlap;""")
        lt.check("long text wraps before the x, never under it", over is False, over)
        reset()

        # A tap right of an item's text: the cursor at the end of that text (not in the next
        # item). A tap on an empty item that already has the cursor is the phone's own (its
        # Paste menu), the plugin leaves it alone.
        reset()
        right = js(CM + """cm.contentDOM.blur(); await wait(200);
            const l = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item')].find(l => l.textContent.includes('Top one'));
            const r = l.getBoundingClientRect(); return { x: r.right - 70, y: r.bottom - 10 };""")
        tap(right)
        at = js(CM + "const h = cm.state.selection.main.head; const line = cm.state.doc.lineAt(h); return { line: line.text, atEnd: h === line.to, focused: cm.hasFocus };")
        lt.check("a tap right of an item's text puts the cursor at the end of that text", at == {"line": "- [ ] Top one", "atEnd": True, "focused": True}, at)
        empty_note = "---" + chr(10) + "keep_color: blue" + chr(10) + "---" + chr(10) + "- [ ] Top one" + chr(10) + "- [ ] " + chr(10) + "- [ ] Top two" + chr(10)
        js(CM + "cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: " + json.dumps(empty_note) + " } }); await wait(500);"
           + " cm.focus(); const d = cm.state.doc.toString(); const l = cm.state.doc.line(d.split(String.fromCharCode(10)).indexOf('- [ ] ') + 1); cm.dispatch({ selection: { anchor: l.to } }); await wait(300);"
           + " window.__tapPrevented = null; if (!window.__tapHook) { window.__tapHook = 1; document.addEventListener('touchend', e => { window.__tapPrevented = e.defaultPrevented; }, false); } return 1;")
        spot = js(CM + """const l = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item')][1]; const r = l.getBoundingClientRect();
            return { x: r.left + 140, y: r.bottom - 10 };""")
        tap(spot)
        own = js(CM + "const h = cm.state.selection.main.head; return { prevented: window.__tapPrevented, line: cm.state.doc.lineAt(h).text, focused: cm.hasFocus };")
        lt.check("a tap on an empty item that has the cursor is the phone's own (Paste menu); the cursor stays there",
                 own == {"prevented": False, "line": "- [ ] ", "focused": True}, own)
        reset()

        # A link in the pop-up opens the linked note in the pop-up; the back arrow returns.
        js(PRE + f"""const other = {json.dumps(F)} + "/Linked.md"; if (!app.vault.getAbstractFileByPath(other)) await app.vault.create(other, "- [ ] Linked item" + String.fromCharCode(10)); return 1;""")
        link_note = "---" + chr(10) + "keep_color: blue" + chr(10) + "---" + chr(10) + "See [[Linked]] here" + chr(10) + "- [ ] Top one" + chr(10)
        js(CM + "cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: " + json.dumps(link_note) + " } }); cm.contentDOM.blur(); await wait(800); return 1;")
        lk = js(CM + """const el = [...cm.contentDOM.querySelectorAll('.cm-hmd-internal-link, .internal-link')].find(e => e.textContent.includes('Linked'));
            if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };""")
        if lk:
            tap(lk)
            time.sleep(1)
        shown = js(PRE + "const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop(); return m ? m.leaf.view.file.basename : null;")
        lt.check("a tapped link opens the linked note in the pop-up", lk is not None and shown == "Linked", (lk, shown))
        js(PRE + "document.querySelector('.fkm-note-modal .fkm-back-button')?.click(); await wait(1000); return 1;")
        back = js(PRE + "const m = [...(app.plugins.plugins['full-keep-mode'].openNotes ?? [])].pop(); return m ? m.leaf.view.file.basename : null;")
        lt.check("…and the back arrow returns to the note with the link", back == "Phone", back)
        # The same while typing, tapped twice: once on, the second tap does
        # nothing; what was typed before is saved.
        js(CM + "cm.focus(); const at = cm.state.doc.toString().indexOf(' here') + 5; cm.dispatch({ changes: { from: at, insert: ' typed' }, selection: { anchor: at + 6 }, userEvent: 'input.type' }); document.body.style.setProperty('--fkm-lift', '250px'); await wait(2600); return 1;")
        lk = js(CM + """const el = [...cm.contentDOM.querySelectorAll('.cm-hmd-internal-link, .internal-link')].find(e => e.textContent.includes('Linked'));
            const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };""")
        for _ in range(2):
            ob.call("Input.dispatchTouchEvent", type="touchStart", touchPoints=[lk])
            ob.call("Input.dispatchTouchEvent", type="touchEnd", touchPoints=[])
        time.sleep(1)
        on = js(PRE + """const m = [...app.plugins.plugins['full-keep-mode'].openNotes].pop(); const { cm } = m.leaf.view.editor; document.body.style.removeProperty('--fkm-lift'); return [m.leaf.view.file.basename, m.history.map(f => f.basename).join(), cm.state.doc.toString().includes('[x]'),
            (await app.vault.read(m.history[0])).includes('here typed'), [...m.contentEl.children].filter(l => l.hasClass('workspace-leaf') && !l.hasClass('fkm-waiting')).length];""")
        lt.check("a link tapped twice while typing goes on once, ticks nothing there, and what was typed is saved",
                 on == ["Linked", "Phone", False, True, 1], on)
        js(PRE + "document.querySelector('.fkm-note-modal .fkm-back-button')?.click(); await wait(600); return 1;")
        reset()

        # Ticking with the keyboard up: the cursor stays in its item, at the same place in its
        # text, and what's typed next goes there (it used to land between a checkbox and its
        # text, and typing broke the item open into brackets).
        print("Ticking while typing")
        reset()
        def tick_while_typing(cursor_in, offset, tick):
            box = js(CM + f"""cm.focus(); const d = cm.state.doc.toString(); cm.dispatch({{ selection: {{ anchor: d.indexOf({json.dumps(cursor_in)}) + {offset} }} }}); await wait(300);
                const l = [...cm.contentDOM.querySelectorAll('.cm-line.fkm-item')].find(l => l.textContent.includes({json.dumps(tick)}));
                const r = l.querySelector('input').getBoundingClientRect(); return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};""")
            tap(box)
            ob.call("Input.insertText", text="X")
            time.sleep(0.5)
            return js(CM + """const h = cm.state.selection.main.head; const line = cm.state.doc.lineAt(h);
                return { line: line.text.trim(), column: h - line.from - (line.text.length - line.text.trimStart().length), focused: cm.hasFocus };""")
        own = tick_while_typing("Top two", 3, "Top two")
        lt.check("ticking the item being typed in (it goes to the ticked section): typing goes on at the end of the item above",
                 own == {"line": "- [ ] Sub twoX", "column": 14, "focused": True}, (own, body()))
        reset()
        other = tick_while_typing("Top two", 2, "Top one")
        lt.check("ticking another item (with sub-items): the cursor stays in its item, typing goes on there",
                 other == {"line": "- [ ] ToXp two", "column": 9, "focused": True}, (other, body()))
        reset()

        print("Swiping")
        base = "- [ ] Top one\n\t- [ ] Sub one\n\t\tsecond line\n\t- [ ] Sub two\n- [ ] Top two\n"
        reset()
        lt.check("swiping an item right indents it", swipe("Top two", 90) == "- [ ] Top one\n\t- [ ] Sub one\n\t\tsecond line\n\t- [ ] Sub two\n\t- [ ] Top two\n")
        reset()
        lt.check("swiping a sub-item left outdents it", swipe("Sub two", -90) == "- [ ] Top one\n\t- [ ] Sub one\n\t\tsecond line\n- [ ] Sub two\n- [ ] Top two\n")
        reset()
        lt.check("not after a long press (that selects text)", swipe("Top two", 90, hold=600) == base)
        reset()
        lt.check("not up or down (scrolling)", swipe("Top two", 5, dy=120) == base)
        reset()
        js(CM + "const d = cm.state.doc.toString(); cm.dispatch({ selection: { anchor: d.indexOf('Top two'), head: d.indexOf('Top two') + 3 } });")
        lt.check("not while text is selected (moving a selection's handles)", swipe("Top two", 90) == base)
        # For 0.7 s after a tap, Obsidian's phone app only shifts what it draws in place of "[ ]",
        # links...: a line break that came into the middle of one broke the editor down.
        moved = js(CM + """cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: '- [ ] 1\\n\\t- [x] \\n- [ ] ' } }); await wait(900);
            cm.focus(); cm.dispatch({ selection: { anchor: cm.state.doc.length }, userEvent: 'select.pointer' }); await wait(30);
            let broke = null;
            try { app.plugins.plugins['full-keep-mode'].shiftItem(cm, 3, 1); } catch (e) { broke = e.message; }
            await wait(300);
            return { broke, text: cm.state.doc.toString() };""")
        lt.check("moving an item right after tapping into it doesn't break the editor", moved == {"broke": None, "text": "- [ ] 1\n\t- [ ] \n\t- [x] "}, moved)

        keyboard()
        native_buttons()
        finger_drag_check()
        edges()
    finally:
        js(PRE + f"""document.querySelectorAll('.modal-container').forEach(m => m.remove()); document.documentElement.style.removeProperty('--keyboard-height');
            const f = app.vault.getAbstractFileByPath({json.dumps(F)}); if (f) await app.vault.delete(f, true); return 1;""")
        phone_layout(False)
    failed = [r for r in lt.results if not r[1]]
    print(f"\n{len(lt.results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
