// The part of monkey.py that runs inside Obsidian: random people using a checklist, and
// after every single thing they do, the rules that must hold whatever it was.
// (Needs lists.js on the page before it.)
(() => {
	const plugin = () => app.plugins.plugins["full-keep-mode"];
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	// Once everything is drawn: a moment, and in it real frames (items glide to their places; on
	// a busy computer no frame comes for a while, and they'd be met halfway).
	const allDrawn = async () => {
		await sleep(350);
		const frames = async n => { for (let k = 0; k < n; k++) await Promise.race([new Promise(r => requestAnimationFrame(r)), sleep(1500)]); };
		await frames(12);
		// What glides starts with the first frame drawn: that can have been only just now.
		const moving = document.getAnimations().filter(a => a.playState !== "finished" && a.effect?.getComputedTiming().endTime < 2000);
		await Promise.race([Promise.allSettled(moving.map(a => a.finished)), sleep(4000)]);
		await frames(2);
	};
	const TASK = /^([ \t]*)([-*+]) \[(.)\](?:\s(.*))?$/;
	const HARD = /^(?:#{1,6}(?:\s|$)|(?:---|\*\*\*|___)\s*$|[-*+]\s|\d+[.)]\s|>|```|~~~|\|)/;
	const blank = t => !t.trim();
	const DEFAULTS = { sinkTicked: true, ghostParents: true, tickSubItems: true, dragHandles: true, maxIndent: 1, alignExtraLines: true };

	function rng(seed) {
		return () => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	// ----- what people have in their notes, and do ---------------------------------------------

	function randomNote(r) {
		const pick = list => list[Math.floor(r() * list.length)];
		let n = 0;
		const words = () => {
			n++;
			const id = `w${n}`;
			return pick([id, id, `${id} milk`, `${id} milk and bread`, `${id} a rather long item that goes on and on, so that it needs a second line on the screen, or even a third one on a phone`,
				`**${id}** bold`, `[[${id}]] link`, `see [[Note|${id}]]`, `${id} 🛒 café`, `\\# ${id}`, `1. ${id}`, `- ${id}`, `${id}: 5 * 3 * 2`, `https://example.com/${id}`, `${id} \\[x\\]`, ""]);
		};
		const lines = [];
		if (r() < 0.3) lines.push("---", "keep_title: Monkey", "tags:", "  - ToDo", "---");
		if (r() < 0.15) lines.push("Some text first", "");
		const tops = 1 + Math.floor(r() * 5);
		for (let t = 0; t < tops; t++) {
			const ticked = r() < 0.35;
			lines.push(`- [${ticked ? "x" : " "}]${r() < 0.03 ? " " : " "}${words()}`);
			if (r() < 0.12) lines.push(r() < 0.7 ? `\town line ${++n}` : `loose line ${++n}`);
			const subs = r() < 0.5 ? 0 : Math.floor(r() * 5);
			for (let s = 0; s < subs; s++) {
				lines.push(`\t- [${r() < (ticked ? 0.9 : 0.35) ? "x" : " "}] ${words()}`);
				if (r() < 0.12) lines.push(r() < 0.7 ? `\t\town line ${++n}` : `loose line ${++n}`);
				if (r() < 0.04) lines.push(`\t\t- [${r() < 0.3 ? "x" : " "}] ${words()}`);
			}
			if (r() < 0.06) lines.push("", ...(r() < 0.5 ? ["Text between", ""] : []));
		}
		if (r() < 0.15) lines.push("", "Some text after");
		return lines.join("\n") + (r() < 0.6 ? "\n" : "");
	}

	// What's done, how often; r: random numbers that say where, so that it can be done again.
	const DO = { click: 10, type: 9, enter: 9, shiftEnter: 3, rawBreak: 3, backspace: 6, del: 5, left: 3, right: 4, up: 3, down: 4, home: 2, end: 4,
		tab: 4, shiftTab: 3, tick: 6, untick: 4, drag: 7, paste: 2, pasteLines: 3, undo: 3, redo: 1, deleteX: 2, deleteTicked: 1, editTicked: 2,
		startOf: 5, endOf: 5, selectBackspace: 3, selectType: 2, selectEnter: 2, selectCut: 1, swipe: 3, props: 4, pasteTop: 1 };
	const KINDS = Object.entries(DO).flatMap(([kind, weight]) => Array(weight).fill(kind));

	function episode(seed, corpus) {
		const r = rng(seed);
		const text = corpus?.length && r() < 0.4 ? corpus[Math.floor(r() * corpus.length)] : randomNote(r);
		const settings = { ...DEFAULTS };
		if (r() < 0.3) {
			const [k, v] = [["maxIndent", 0], ["maxIndent", 2], ["ghostParents", false], ["sinkTicked", false], ["tickSubItems", false], ["alignExtraLines", false], ["dragHandles", false]][Math.floor(r() * 7)];
			settings[k] = v;
		}
		const actions = [];
		for (let k = 4 + Math.floor(r() * 14); k > 0; k--) actions.push({ kind: KINDS[Math.floor(r() * KINDS.length)], a: r(), b: r(), c: r(), d: r() });
		return { seed, text, settings, actions };
	}

	// ----- the editor they use -----------------------------------------------------------------

	const PATH = "Full Keep Mode tests/Monkey.md";
	let getView = null; // -> the MarkdownView showing the test note
	let lastText = "";
	let begin = ""; // the note this session began with
	function cmOf() {
		const view = getView();
		if (view?.file?.path !== PATH) throw new Error("Not the test note: stopping.");
		return view.editor.cm;
	}

	const KEY = { Enter: 13, Backspace: 8, Delete: 46, Tab: 9, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Home: 36, End: 35 };
	const press = (cm, key, more = {}) => cm.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode: KEY[key], which: KEY[key], bubbles: true, cancelable: true, ...more }));
	const lineOfEl = (cm, el) => cm.state.doc.lineAt(cm.posAtDOM(el));
	const rowsOf = cm => [...cm.contentDOM.querySelectorAll(".cm-line")].filter(el => el.getBoundingClientRect().height > 2).map(el => ({ el, line: lineOfEl(cm, el) }));
	const startOf = text => TASK.exec(text) ? Math.min(TASK.exec(text)[1].length + 6, text.length) : text.match(/^[ \t]*/)[0].length;
	const at = (list, f) => list[Math.min(list.length - 1, Math.floor(f * list.length))];
	const caret = (cm, pos) => { cm.focus(); cm.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" }); };
	const paste = (cm, text) => {
		const data = new DataTransfer();
		data.setData("text/plain", text);
		cm.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
	};
	const PASTES = ["P1\nP2", "P1\n\tP2\nP3", "- [ ] P1\n- [x] P2", "- [ ] P1\n\t- [ ] P2\n- [ ] P3", "P1\n\nP2\n", "\nP1", "- P1\n- P2", "P1\r\nP2"];

	// Does it; returns what it was (or null: not possible here), and the letters it brings in.
	async function act(action) {
		const cm = cmOf();
		const { state } = cm;
		lastText = `${action.kind}: ${state.doc.toString()}`;
		const rows = rowsOf(cm);
		if (!rows.length) return null;
		app.workspace.editorSuggest?.close();
		const row = at(rows, action.a);
		const items = rows.filter(x => TASK.test(x.line.text));
		// A tap doesn't end up in the middle of the marks that are out of sight ("**", "[[Note|").
		const tappable = (line, pos) => {
			for (const m of line.text.matchAll(/\[\[(?:[^\]|]*\|)?|\]\]|\*\*|\\(?=[#[\]])/g)) if (pos - line.from > m.index && pos - line.from < m.index + m[0].length) return line.from + m.index + m[0].length;
			return pos;
		};
		const random = x => tappable(x.line, x.line.from + startOf(x.line.text) + Math.round(action.b * (x.line.length - startOf(x.line.text))));
		const section = sel => [...cm.contentDOM.querySelectorAll(`.fkm-ghost-child ${sel}`)];
		let whole = false; // (one item's line selected, checkbox and all)
		const select = () => {
			const other = at(rows, action.c);
			let from = random(row);
			// (Like a tap, a selection's end is never in the middle of marks out of sight: a finger
			// can't put it there.)
			let to = tappable(other.line, other.line.from + startOf(other.line.text) + Math.round(action.d * (other.line.length - startOf(other.line.text))));
			// Or as a triple click does (a whole line), Shift+Down (whole lines, up to the start of the
			// next) and Shift+Right at a line's end (just that).
			const how = action.a * 20 % 1;
			const [low, high] = [cm.state.doc.lineAt(Math.min(from, to)), cm.state.doc.lineAt(Math.max(from, to))];
			const nextStart = Math.min(high.to + 1, cm.state.doc.length);
			if (how < 0.1) [from, to] = [row.line.from, row.line.to];
			else if (how < 0.2) [from, to] = [low.from, nextStart];
			else if (how < 0.3) [from, to] = [Math.min(from, to), nextStart];
			whole = how < 0.1 && startOf(row.line.text) > 0;
			cm.focus();
			cm.dispatch({ selection: { anchor: from, head: to }, userEvent: "select.pointer" });
			const sel = cm.state.selection.main;
			return !sel.empty;
		};
		switch (action.kind) {
			case "click": caret(cm, random(row)); return { what: "click" };
			case "startOf": caret(cm, row.line.from + startOf(row.line.text)); return { what: "click" };
			case "endOf": caret(cm, row.line.to); return { what: "click" };
			case "type": cm.dispatch(state.replaceSelection("Q"), { userEvent: "input.type", scrollIntoView: true }); return { what: "type", brings: "Q" };
			case "enter": press(cm, "Enter"); return { what: "enter" };
			case "shiftEnter": press(cm, "Enter", { shiftKey: true }); return { what: "shiftEnter" };
			case "rawBreak": cm.dispatch(state.replaceSelection("\n"), { userEvent: "input.type" }); return { what: "rawBreak" };
			case "backspace": press(cm, "Backspace"); return { what: "backspace" };
			case "del": press(cm, "Delete"); return { what: "delete" };
			case "left": press(cm, "ArrowLeft"); return { what: "arrow", key: "left" };
			case "right": press(cm, "ArrowRight"); return { what: "arrow", key: "right" };
			case "up": press(cm, "ArrowUp"); return { what: "arrow", key: "up" };
			case "down": press(cm, "ArrowDown"); return { what: "arrow", key: "down" };
			case "home": press(cm, "Home"); return { what: "arrow", key: "home" };
			case "end": press(cm, "End"); return { what: "arrow", key: "end" };
			case "tab": if (!cm.state.doc.lineAt(cm.state.selection.main.head).text.trim()) return null; press(cm, "Tab"); return { what: "indent" };
			case "shiftTab": press(cm, "Tab", { shiftKey: true }); return { what: "indent" };
			case "tick": case "untick": {
				const boxes = action.kind === "tick" ? items.map(x => x.el.querySelector("input.task-list-item-checkbox")).filter(Boolean) : section("input");
				if (!boxes.length) return null;
				at(boxes, action.a).click();
				return { what: "tick" };
			}
			case "drag": {
				const grips = items.map(x => x.el.querySelector(".fkm-grip")).filter(Boolean);
				if (!grips.length) return null;
				const grip = at(grips, action.a);
				grip.setPointerCapture = () => {};
				const g = grip.getBoundingClientRect();
				const t = at(rows, action.b).el.getBoundingClientRect();
				const x0 = g.left + g.width / 2, y0 = g.top + g.height / 2;
				const x1 = x0 + (action.c < 0.5 ? 0 : Math.round((action.c - 0.75) * 240)), y1 = t.top + t.height * action.d;
				const event = (type, x, y) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true, bubbles: true, cancelable: true });
				grip.dispatchEvent(event("pointerdown", x0, y0));
				for (const f of [0.3, 0.7, 1]) window.dispatchEvent(event("pointermove", x0 + (x1 - x0) * f, y0 + (y1 - y0) * f));
				window.dispatchEvent(event("pointerup", x1, y1));
				return { what: "drag" };
			}
			case "swipe": {
				if (!document.body.hasClass("is-mobile") || !items.length) return null;
				const x = at(items, action.a);
				const b = x.el.getBoundingClientRect();
				const dx = action.b < 0.5 ? -80 : 80;
				const touch = k => new Touch({ identifier: 1, target: x.el, clientX: b.left + b.width / 2 + dx * k, clientY: b.top + b.height / 2 });
				for (const [type, k] of [["touchstart", 0], ["touchmove", 0.3], ["touchmove", 0.7], ["touchmove", 1], ["touchend", 1]]) {
					x.el.dispatchEvent(new TouchEvent(type, { touches: type === "touchend" ? [] : [touch(k)], changedTouches: [touch(k)], bubbles: true, cancelable: true }));
				}
				return { what: "indent" };
			}
			case "paste": paste(cm, "P0"); return null; // (Obsidian's own, for what comes next)
			case "pasteLines": { const text = at(PASTES, action.a); paste(cm, text); return { what: "paste", brings: text }; }
			case "undo": if (state.doc.toString() === begin) return null; getView().editor.undo(); return { what: "undo" };
			case "redo": getView().editor.redo(); return { what: "undo" };
			case "deleteX": {
				const x = cm.contentDOM.querySelector(".cm-line.fkm-item.cm-active .fkm-delete");
				if (!x) return null;
				x.click();
				return { what: "deleteX" };
			}
			case "deleteTicked": { const x = section(".fkm-delete"); if (!x.length) return null; at(x, action.a).click(); return { what: "deleteX" }; }
			case "editTicked": {
				const texts = section(".fkm-ticked-text");
				if (!texts.length) return null;
				const text = at(texts, action.a);
				text.focus();
				text.textContent += "T";
				text.dispatchEvent(new InputEvent("input", { bubbles: true }));
				text.blur();
				return { what: "editTicked", brings: "T" };
			}
			case "selectBackspace": if (!select()) return null; press(cm, "Backspace"); return { what: "selectDelete" };
			case "selectCut": {
				if (!select()) return null;
				const data = new DataTransfer(); // (not the computer's clipboard)
				cm.contentDOM.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }));
				return { what: "selectCut", cut: data.getData("text/plain") };
			}
			case "selectType": {
				if (!select()) return null;
				// (Half the time typed like a keyboard does: announced first - the editor can do it itself
				// then - else done by the browser, which changes what's drawn first.)
				if (action.a < 0.5) {
					await sleep(40); // (a selection is on the screen before anyone types over it)
					const said = new InputEvent("beforeinput", { inputType: "insertText", data: "Q", bubbles: true, cancelable: true });
					if (cm.contentDOM.dispatchEvent(said)) document.execCommand("insertText", false, "Q");
				}
				else cm.dispatch(cm.state.replaceSelection("Q"), { userEvent: "input.type" });
				return { what: "selectType", brings: "Q", whole };
			}
			case "selectEnter": if (!select()) return null; press(cm, "Enter"); return { what: "selectDelete" };
			case "props": {
				// The title, colour, a label or the pin changed while typing (what's typed not saved yet).
				const p = plugin();
				const view = getView();
				const file = view.file;
				// (Typing over a selection replaces it: the cursor alone here, so what's lost is lost.)
				if (!state.selection.main.empty) cm.dispatch({ selection: { anchor: state.selection.main.head }, userEvent: "select" });
				cm.dispatch(cm.state.replaceSelection("Q"), { userEvent: "input.type", scrollIntoView: true });
				const between = cm.state.doc.toString(); // (Undo can come back to it)
				const change = [
					() => p.setTitle(file, at(["Monkey?", "Monkey*", ""], action.b)), // (titles whose file name stays "Monkey")
					() => p.setColor(file, action.b < 0.5 ? "red" : null),
					() => p.setLabel(file, "Lbl", action.b < 0.5),
					() => p.togglePin(view),
				][Math.floor(action.c * 4)];
				// (Pinned or not, and its title, as the note's text says now, not as Obsidian last read it, maybe
				// in the session before: or the same session comes out differently each time.)
				const pinned = /^---\n(?:.*\n)*?keep_pinned: true\n/.test(between);
				p.isPinned = f => (f === file ? pinned : Object.getPrototypeOf(p).isPinned.call(p, f));
				const titled = /^---\n(?:.*\n)*?keep_title: (.*)\n/.exec(between.slice(0, between.indexOf("\n---\n", 3) + 5));
				p.titleOf = f => (f === file ? (titled ? titled[1].replace(/^"(.*)"$/, "$1") : file.basename) : Object.getPrototypeOf(p).titleOf.call(p, f));
				const done = change();
				delete p.isPinned;
				delete p.titleOf;
				if (action.d < 0.5) await sleep(Math.round(action.d * 60));
				const now = cmOf();
				now.dispatch(now.state.replaceSelection("R"), { userEvent: "input.type", scrollIntoView: true });
				await done;
				return { what: "props", brings: "QR", between };
			}
			case "pasteTop": {
				// Text that comes in at the very start (dropped there, or pasted with the cursor there).
				cm.dispatch({ changes: { from: 0, insert: "P0\n" }, userEvent: "input.paste" });
				return { what: "pasteTop", brings: "P0" };
			}
		}
		return null;
	}

	// ----- the rules ---------------------------------------------------------------------------

	const letters = text => text.replace(/^([ \t]*[-*+] )\[.\]/gm, "$1").replace(/[^\p{L}\p{N}]/gu, "");
	// A note's text without its properties.
	const bodyOf = text => (text.startsWith("---\n") && text.indexOf("\n---\n", 3) > 0 ? text.slice(text.indexOf("\n---\n", 3) + 5) : text);
	const bag = text => [...letters(text)].sort().join("");
	// Letters of `a` that `b` hasn't got.
	const missing = (a, b) => {
		const have = new Map();
		for (const ch of letters(b)) have.set(ch, (have.get(ch) ?? 0) + 1);
		let out = "";
		for (const ch of letters(a)) { const k = have.get(ch) ?? 0; if (k) have.set(ch, k - 1); else out += ch; }
		return out;
	};

	// A note's lists, read by the test's own rules: each item with its lines, and whether it's
	// out of the list (in the ticked section).
	function read(text, settings) {
		const lines = text.split("\n");
		const items = [];
		let block = -1, open = false, front = 0;
		if (lines[0] === "---") front = Math.max(0, lines.indexOf("---", 1) + 1);
		for (let i = front; i < lines.length; i++) {
			const m = TASK.exec(lines[i]);
			if (m) {
				if (!open) { open = true; block++; }
				const tabs = (m[1].match(/\t/g) ?? []).length;
				items.push({ line: i + 1, block, depth: tabs + Math.ceil((m[1].length - tabs) / 4), ticked: m[3] !== " ", text: m[4] ?? "", extra: [] });
			} else if (open) {
				const t = lines[i];
				if (blank(t) && !/^[ \t]/.test(t)) {
					let k = i + 1;
					while (k < lines.length && blank(lines[k])) k++;
					if (k < lines.length && /^[ \t]/.test(lines[k]) && !TASK.test(lines[k])) items[items.length - 1].extra.push(t);
					else open = false;
				} else if (!/^[ \t]/.test(t) && HARD.test(t)) open = false;
				else items[items.length - 1].extra.push(t);
			}
		}
		const stack = [];
		for (const item of items) {
			while (stack.length && (stack[stack.length - 1].block !== item.block || stack[stack.length - 1].depth >= item.depth)) stack.pop();
			const parent = stack[stack.length - 1];
			item.orphan = !item.ticked && stack.some(p => p.ticked);
			item.hidden = settings.sinkTicked && (!!parent?.hidden || (item.ticked && (settings.ghostParents || !stack.length)));
			stack.push(item);
		}
		const hiddenLines = new Set(items.filter(i => i.hidden).flatMap(i => [i.line, ...i.extra.map((_, k) => i.line + 1 + k)]));
		return { lines, items, front, blocks: block + 1, hiddenLines,
			shown: lines.filter((_, i) => i >= front && !hiddenLines.has(i + 1)).join("\n"),
			out: lines.filter((_, i) => hiddenLines.has(i + 1)).join("\n"),
			orphans: items.filter(i => i.orphan).length,
			loose: items.reduce((n, i) => n + i.extra.filter(t => !/^[ \t]/.test(t) && !blank(t)).length, 0),
			broken: lines.filter((t, i) => i >= front && !TASK.test(t) && /^[ \t]*[-*+]? ?\[[ xX]?\]?/.test(t) && /\[[ xX]?\]|^[ \t]*[-*+] \[/.test(t)).length + lines.filter(t => /\S.*[-*+] \[[ xX]\] /.test(t)).length };
	}

	const errors = [];
	let listening = false;
	function listen() {
		if (listening) return;
		listening = true;
		window.addEventListener("error", e => errors.push(`error: ${e.message}`));
		window.addEventListener("unhandledrejection", e => errors.push(`rejection: ${e.reason?.stack ?? e.reason}`.slice(0, 300)));
		const original = console.error;
		console.error = (...args) => { errors.push(args.map(a => a?.stack ?? String(a)).join(" ").slice(0, 300)); original(...args); };
	}

	const firstLetter = el => {
		const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		for (let n; (n = walk.nextNode());) {
			if (n.parentElement.closest(".fkm-prefix, .fkm-gap, .fkm-extra-spacer, .fkm-delete, .cm-fold-indicator")) continue;
			const i = n.textContent.search(/\S/);
			if (i < 0) continue;
			const range = document.createRange();
			range.setStart(n, i); range.setEnd(n, i + 1);
			// (A tag or code drawn as a pill: the pill is what lines up, its letters sit inside it.)
			const pill = n.parentElement.closest(".cm-hashtag, .cm-inline-code:not(.cm-hmd-indented-code)");
			const x = pill && n === pill.firstChild && i === 0 ? pill.getBoundingClientRect().left : range.getBoundingClientRect().left;
			return { x, rtl: /[֐-ࣿ]/.test(n.textContent) };
		}
		return null;
	};
	// Where the browser draws the cursor: the left edge of what comes right after it.
	const drawnCaret = () => {
		const sel = getSelection();
		const n = sel?.anchorNode, o = sel?.anchorOffset;
		if (!n) return null;
		const left = (t, i) => { const range = document.createRange(); range.setStart(t, i); range.setEnd(t, Math.min(i + 1, t.length)); return range.getBoundingClientRect().left; };
		if (n.nodeType === 3) return { line: n.parentElement.closest(".cm-line"), x: o < n.length ? left(n, o) : null };
		const next = n.childNodes[o];
		return { line: (n.closest ? n.closest(".cm-line") : null), x: !next ? null : next.nodeType === 3 ? (next.length ? left(next, 0) : null) : next.getBoundingClientRect().left };
	};

	// An item's text that wraps goes on right under where it starts (not at the edge, not under
	// the checkbox) - what's wrong, or null.
	function hangs(cm) {
		for (const line of cm.contentDOM.querySelectorAll(".cm-line.fkm-item.fkm-task")) {
			const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
			let node, first = null;
			while ((node = walker.nextNode())) {
				if (node.parentElement.closest(".fkm-prefix, .cm-widgetBuffer, .fkm-gap")) continue; // (the checkbox, the space after it)
				const i = node.textContent.search(/\S/);
				if (i >= 0) { first = [node, i]; break; } // (also after spaces the text starts with)
			}
			if (!first || /[֐-ࣿ]/.test(line.textContent)) continue;
			const range = document.createRange();
			range.setStart(first[0], first[1]);
			range.setEnd(line, line.childNodes.length);
			const rects = [...range.getClientRects()].filter(r => r.width > 1);
			if (rects.length < 2) continue;
			const wrapped = rects.filter(r => r.top > rects[0].top + 4);
			const left = wrapped.length ? Math.min(...wrapped.map(r => r.left)) : null;
			if (left !== null && left < rects[0].left - 2) return `the wrapped lines of "${line.textContent.trim().slice(0, 24)}" start at ${Math.round(left)}, not under its text (${Math.round(rects[0].left)})`;
		}
		return null;
	}

	// How the editor looks: the first thing wrong with it, or null.
	function looks(cm, settings) {
		const doc = cm.state.doc;
		const text = doc.toString();
		const now = read(text, settings);
		if (cm.viewport.from > 0 || cm.viewport.to < doc.length) return null; // only part of it is drawn
		const rows = rowsOf(cm);
		const list = rows.filter(x => x.el.hasClass("fkm-item")).map(x => x.line.number);
		const expected = now.items.filter(i => !i.hidden).map(i => i.line);
		if (list.join() !== expected.join()) return `the list shows lines ${list.join()} instead of ${expected.join()}`;
		// (A long section draws only its rows near the screen: those have to be the right ones, and
		// nothing on the screen may be left empty. The others count by what it would draw.)
		const own = rows => rows.filter(row => !row.ghost).map(row => row.line);
		const section = [];
		for (const dom of cm.contentDOM.querySelectorAll(".fkm-ticked-section")) {
			const drawn = [...dom.querySelectorAll(".fkm-ghost-child")].map(el => el.fkmRow.line);
			const all = dom.fkmSection; // (not in versions before 2.5.44: they draw everything)
			section.push(...all ? own(all.groups.flat()) : drawn);
			if (!all) continue;
			const near = own(all.groups.slice(dom.fkmFrom, dom.fkmTo).flat());
			if (drawn.join() !== near.join()) return `the ticked section has drawn lines ${drawn.join()} instead of ${near.join()}`;
			const screen = cm.scrollDOM.getBoundingClientRect();
			const top = Math.max(screen.top, 0), bottom = Math.min(screen.bottom, window.innerHeight);
			for (const room of dom.querySelectorAll(":scope > .fkm-room-above, :scope > .fkm-room-below")) {
				const { top: from, bottom: to } = room.getBoundingClientRect();
				if (to > top + 1 && from < bottom - 1) return `the ticked section is empty on the screen from ${Math.round(Math.max(from, top))} to ${Math.round(Math.min(to, bottom))}`;
			}
			if (!all.long && drawn.length !== own(all.groups.flat()).length) return "a short ticked section isn't drawn whole";
		}
		const hidden = now.items.filter(i => i.hidden).map(i => i.line);
		if (section.join() !== hidden.join()) return `the ticked section shows lines ${section.join()} instead of ${hidden.join()}`;
		const labels = [...cm.contentDOM.querySelectorAll(".fkm-ticked-label")].reduce((n, el) => n + parseInt(el.textContent, 10), 0);
		if (labels !== hidden.length) return `the divider says ${labels} ticked items, there are ${hidden.length}`;
		const onCard = problem(CARD, text, settings);
		if (onCard) return onCard;
		// Everything lined up: per level, one place for the checkboxes and one for the text.
		const content = cm.contentDOM.getBoundingClientRect();
		const boxes = new Map(), texts = new Map();
		for (const item of now.items) {
			if (item.hidden || now.items.find(i => i.block === item.block).depth) continue; // (a list that begins indented is odd anyway)
			const of = n => rows.find(x => x.line.number === n)?.el;
			const el = of(item.line);
			if (!el) continue;
			const box = el.querySelector("input.task-list-item-checkbox")?.getBoundingClientRect();
			if (!box) return `line ${item.line} has no checkbox`;
			(boxes.get(item.depth) ?? boxes.set(item.depth, []).get(item.depth)).push(box.left);
			if (!settings.alignExtraLines) continue;
			// (A text that starts with spaces: all its lines start that much further - its own line up.)
			const own = /^\s/.test(lineOfEl(cm, el).text.slice(startOf(lineOfEl(cm, el).text)));
			if (own) {
				const x0 = firstLetter(el)?.x;
				for (const e of item.extra.map((_, k) => of(item.line + 1 + k))) {
					const raw = e && lineOfEl(cm, e).text;
					const letter = e && !/^\s|^[-*+] |^\d+[.)] /.test(raw.slice(startOf(raw))) && firstLetter(e);
					if (x0 != null && letter && !letter.rtl && Math.abs(letter.x - x0) > 1.6) return `the lines of an item starting with spaces aren't lined up (${Math.round(x0)}, ${Math.round(letter.x)})`;
				}
			}
			for (const e of own ? [] : [el, ...item.extra.map((_, k) => of(item.line + 1 + k))]) {
				const raw = e && lineOfEl(cm, e).text;
				const letter = e && !/^\s|^[-*+] |^\d+[.)] /.test(raw.slice(startOf(raw))) && firstLetter(e);
				if (letter && !letter.rtl) (texts.get(item.depth) ?? texts.set(item.depth, []).get(item.depth)).push(letter.x);
			}
		}
		for (const [name, map] of [["checkboxes", boxes], ["texts", texts]]) {
			for (const [depth, xs] of map) if (depth < 5 && Math.max(...xs) - Math.min(...xs) > 1.6) return `${name} of level ${depth} aren't lined up (${[...new Set(xs.map(Math.round))].join(", ")})`;
		}
		if (settings.alignExtraLines) {
			const wrong = hangs(cm);
			if (wrong) return wrong;
		}
		const tops = rows.map(x => x.el.getBoundingClientRect());
		for (let i = 1; i < tops.length; i++) if (tops[i].top < tops[i - 1].bottom - 1.5) return `lines ${rows[i - 1].line.number} and ${rows[i].line.number} overlap`;
		for (let i = 0; i < tops.length; i++) if (tops[i].right > content.right + 1.5) return `line ${rows[i].line.number} is wider than the note`;
		// The cursor: at the text, never in front of it, never in a hidden item.
		const sel = cm.state.selection.main;
		if (sel.empty && sel.head >= (now.front ? doc.line(now.front).to : 0)) {
			const line = doc.lineAt(sel.head);
			// (When every item is ticked it can have no other place to be.)
			const lastItem = now.items[now.items.length - 1];
			const waits = !!lastItem && now.items.every(i => i.hidden) && (now.blocks > 1 || lastItem.line + lastItem.extra.length === doc.lines);
			if (now.hiddenLines.has(line.number) && !waits) return `the cursor is in line ${line.number}, which is in the ticked section`;
			const inList = now.items.some(i => i.line <= line.number && line.number <= i.line + i.extra.length);
			if (inList && sel.head < line.from + startOf(line.text)) return `the cursor is in front of line ${line.number}'s text`;
			if (inList && cm.hasFocus) {
				const drawn = drawnCaret();
				const el = rows.find(x => x.line.number === line.number)?.el;
				const letter = el && firstLetter(el);
				if (drawn?.x != null && letter && !/^\s/.test(line.text.slice(startOf(line.text))) && !letter.rtl && drawn.x < letter.x - 2 && settings.alignExtraLines && !/^(?:[-*+]|\d+[.)]) /.test(line.text.slice(startOf(line.text)))) return `the cursor is drawn left of line ${line.number}'s text (${Math.round(drawn.x)} < ${Math.round(letter.x)})`;
			}
		}
		return null;
	}
	let CARD = null; // the plugin's functions, for lists.js's rules

	// What something someone did may change - the first thing wrong, or null.
	function broke(did, before, after, settings, past) {
		const a = read(before.text, settings), b = read(after.text, settings);
		const grew = (name, what) => (b[name] > a[name] ? `${what} (${a[name]} -> ${b[name]})` : null);
		const gone = missing(before.text, after.text), come = missing(after.text, before.text);
		const brings = letters(did.brings ?? "");
		const empty = before.anchor === before.head;
		const inItem = a.items.find(i => i.line <= before.line && before.line <= i.line + i.extra.length);
		// Where there's no place for text in the list, it starts a new item.
		const fresh = !!inItem?.hidden || (!inItem && a.lines[before.line - 1] === "" && a.items.some(i => i.line + i.extra.length === before.line - 1));
		const spent = empty ? "" : before.text.slice(Math.min(before.anchor, before.head), Math.max(before.anchor, before.head));
		switch (did.what) {
			case "click": case "arrow":
				if (after.text !== before.text) return "moving the cursor changed the note";
				if (did.what === "arrow" && empty && !document.body.hasClass("is-phone")) {
					const last = before.head >= before.text.length, first = before.head <= after.bodyStart + startOf(b.lines[b.front] ?? "");
					if (did.key === "right" && after.head <= before.head && !last && b.hiddenLines.size === 0) return "Right doesn't move the cursor on";
					if (did.key === "left" && after.head >= before.head && !first && b.hiddenLines.size === 0) return "Left doesn't move the cursor back";
				}
				return null;
			case "undo": // (the properties aren't the text: changing them isn't undone with it)
				return past.some(text => bodyOf(text) === bodyOf(after.text)) ? null : "undo made a note that never was";
			case "props": case "pasteTop": {
				// The properties stay the first thing in the note, whole; nothing typed is lost or lands in them.
				const was = bodyOf(before.text), now = bodyOf(after.text);
				if (did.what === "pasteTop" && before.bodyStart && after.text.slice(0, after.bodyStart) !== before.text.slice(0, before.bodyStart)) return `text that came in at the very start went into the properties`;
				if (missing(was + brings, now)) return `${did.what === "props" ? "changing the properties while typing" : "text at the very start"} lost "${missing(was + brings, now)}"`;
				if (missing(now, was + brings)) return `${did.what === "props" ? "changing the properties while typing" : "text at the very start"} brought "${missing(now, was + brings)}"`;
				if (/^(?:keep_\w+|tags):/m.test(now) && !/^(?:keep_\w+|tags):/m.test(was)) return "properties ended up in the note's text";
				if (/\S---$/m.test(now) && !/\S---$/m.test(was)) return "text got glued to a \"---\"";
				return null;
			}
			case "tick":
				if (gone || come) return `ticking changed the text (lost "${gone}", new "${come}")`;
				if (a.items.length !== b.items.length) return "ticking changed the number of items";
				return grew("blocks", "ticking split a list") ?? grew("broken", "ticking broke a checkbox");
			case "indent": case "drag":
				if (did.what === "indent" && (!inItem || !empty)) return null; // Obsidian's own Tab
				if (gone || come) return `moving changed the text (lost "${gone}", new "${come}")`;
				if (a.items.length !== b.items.length) return `moving changed the number of items (${a.items.length} -> ${b.items.length})`;
				if (settings.ghostParents && missing(a.shown, b.shown)) return `moving made an item vanish from the list ("${missing(a.shown, b.shown)}")`;
				return grew("blocks", "moving split a list") ?? grew("loose", "moving left a line without indentation") ?? grew("broken", "moving broke a checkbox") ?? (settings.sinkTicked && settings.ghostParents ? grew("orphans", "moving put an open item under a ticked one") : null);
			case "type":
				if (come !== missing(brings, "") && !(empty === false)) return `typing brought "${come}"`;
				if (empty && gone) return `typing lost "${gone}"`;
				if (empty && missing(a.shown + brings, b.shown)) return `what's typed doesn't show ("${missing(a.shown + brings, b.shown)}")`;
				if (empty && missing(a.out, b.out)) return `typing changed a ticked item ("${missing(a.out, b.out)}")`;
				if (empty && b.items.length !== a.items.length + (fresh ? 1 : 0)) return `typing made ${b.items.length - a.items.length} new items`;
				return grew("blocks", "typing split a list") ?? (inItem ? grew("loose", "typing left a line without indentation") : null) ?? grew("broken", "typing broke a checkbox");
			case "enter": case "shiftEnter": case "rawBreak":
				if (!inItem) return null; // Obsidian's own
				if (come) return `Enter brought "${come}"`;
				// ("01. " that comes to a line's start: Obsidian itself makes it "1. ", in any note.)
				const zeros = /^0+(?=\d+[.)] )/.exec(before.text.slice(Math.max(before.anchor, before.head)))?.[0] ?? "";
				if (missing(gone, spent + zeros)) return `Enter lost "${gone}"`;
				if (empty && (did.what !== "shiftEnter" || fresh) && b.items.length !== a.items.length + 1) return `Enter made ${b.items.length - a.items.length} new items`;
				if (empty && missing(a.out, b.out)) return `Enter changed a ticked item ("${missing(a.out, b.out)}")`;
				if (empty && missing(missing(a.shown, b.shown), zeros)) return `Enter made an item vanish from the list ("${missing(a.shown, b.shown)}")`;
				const further = inItem.line < before.line && before.column <= startOf(a.lines[before.line - 1]);
				// (Enter at the start of an item's line: the empty lines above it go, the list stays one.)
				let blanks = 0;
				for (let k = before.line - 1; further && k > inItem.line && !a.lines[k - 1]; k--) blanks++;
				if (empty && !fresh && after.row !== before.row + (further && did.what !== "shiftEnter" ? -blanks : 1)) return `Enter moved the cursor ${after.row - before.row} rows`;
				// (A selection can take the empty line above a text along, which is the item's then.)
				return grew("blocks", "Enter split a list") ?? (empty ? grew("loose", "Enter left a line without indentation") : null) ?? grew("broken", "Enter broke a checkbox");
			case "backspace": case "delete":
				if (come) return `deleting brought "${come}"`;
				if (empty && [...gone].length > 1) return `one key press deleted "${gone}"`;
				if (missing(gone, spent) && !empty) return `deleting lost "${missing(gone, spent)}", which wasn't selected`;
				if (empty && missing(a.out, b.out)) return `deleting changed a ticked item ("${missing(a.out, b.out)}")`;
				if (!empty && missing(a.out, b.out)) return `deleting what's selected also deleted ticked items, out of sight ("${missing(a.out, b.out)}")`;
				// (Joined to a text above the list, an item leaves its ticked sub-items on their own: into the ticked section.)
				const left = b.items.length < a.items.length ? a.items.filter(i => i.ticked && !i.hidden && i.depth > inItem?.depth).map(i => [i.text, ...i.extra].join("\n")).join("\n") : "";
				if (empty && inItem && missing(missing(missing(a.shown, b.shown), gone), left)) return `deleting made an item vanish from the list ("${missing(a.shown, b.shown)}")`;
				return grew("blocks", "deleting split a list") ?? (empty && inItem && did.what === "backspace" ? grew("loose", "deleting left a line without indentation") : null) ?? grew("broken", "deleting broke a checkbox");
			case "selectDelete": case "selectType": case "selectCut":
				if (did.what === "selectCut" && bag(did.cut) !== bag(gone)) return `Cut put "${letters(did.cut)}" in the clipboard but took "${gone}" away`;
				if (missing(come, brings)) return `deleting a selection brought "${come}"`;
				if (missing(a.out, b.out)) return `deleting a selection also deleted ticked items, out of sight ("${missing(a.out, b.out)}")`;
				if (did.whole && b.items.length !== a.items.length) return `typing over an item's line took its checkbox away (${a.items.length} -> ${b.items.length} items)`;
				return grew("broken", "deleting a selection broke a checkbox");
			case "paste":
				if (empty && gone) return `pasting lost "${gone}"`;
				if (empty && missing(brings, come)) return `pasting left out "${missing(brings, come)}"`;
				if (!inItem || did.brings.startsWith("- P")) return null;
				if (empty && missing(a.out, b.out)) return `pasting changed a ticked item ("${missing(a.out, b.out)}")`;
				if (empty && !did.brings.includes("[x]") && missing(a.shown, b.shown)) return `pasting made an item vanish from the list ("${missing(a.shown, b.shown)}")`;
				return (a.lines[before.line - 1].trim() ? grew("loose", "pasting left a line without indentation") : null) ?? (empty ? grew("blocks", "pasting split a list") : null);
			case "editTicked":
				if (gone || come !== brings) return `editing a ticked item lost "${gone}", brought "${come}"`;
				return a.items.length === b.items.length ? null : "editing a ticked item changed the number of items";
			case "deleteX":
				if (come) return `the x brought "${come}"`;
				return grew("loose", "the x left a line without indentation") ?? grew("broken", "the x broke a checkbox") ?? grew("blocks", "the x split a list");
		}
		return null;
	}

	const known = rule => rule && (window.__known ?? []).some(k => new RegExp(k).test(rule)) ? null : rule;

	const note = () => {
		const cm = cmOf();
		const sel = cm.state.selection.main;
		const line = cm.state.doc.lineAt(sel.head).number;
		const rows = rowsOf(cm).map(x => x.line.number);
		const front = cm.state.doc.line(1).text === "---" ? cm.state.doc.toString().indexOf("\n---\n", 3) + 5 : 0;
		return { text: cm.state.doc.toString(), head: sel.head, anchor: sel.anchor, line, column: sel.head - cm.state.doc.line(line).from, row: rows.indexOf(line), bodyStart: front };
	};

	// One person's session; { trace } or { trace, failure }.
	async function play(ep, { look = true } = {}) {
		const p = plugin();
		Object.assign(p.settings, ep.settings);
		let cm = cmOf();
		const { time } = cm.state.update({}).constructor; // (a step of its own for undo: long ago)
		cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: ep.text }, selection: { anchor: ep.text.length }, annotations: time.of(Date.now() - 60000) });
		p.refreshEditors();
		await sleep(look ? 30 : 5);
		errors.length = 0;
		const start = begin = cmOf().state.doc.toString();
		const past = [start];
		const trace = [];
		const fail = (rule, action, before, after, did) => ({ trace, failure: { rule, seed: ep.seed, settings: ep.settings, step: trace.length, did: action.kind, what: did?.what, before, after } });
		for (const action of ep.actions) {
			const before = note();
			let did;
			try { did = await act(action); } catch (e) { return fail(`exception: ${e.message}`, action, before, note()); }
			await sleep(did?.what === "click" ? 30 : 4); // (nobody is faster; Obsidian opens up a link there)
			// (a selection made on the way there counts as the state before)
			if (did && /^select/.test(did.what)) before.anchor = -1;
			const after = note();
			trace.push(`${action.kind} ${after.head} ${after.text}`);
			if (errors.length) return fail(`error: ${errors[0]}`, action, before, after, did);
			// Whatever it was: the properties stay the first thing in the note, unchanged (unless
			// they were what was changed), and the cursor is never in them.
			// (Undo takes back a change of the properties too, like any other.)
			const properties = before.text.slice(0, before.bodyStart);
			if (properties && !["props", "undo"].includes(did?.what) && !after.text.startsWith(properties)) return fail(`${action.kind} changed the properties or put something in front of them`, action, before, after, did);
			const propertyLines = text => /^(?:keep_\w+|tags):/m.test(bodyOf(text)) || /\S---$/m.test(text);
			if (propertyLines(after.text) && !propertyLines(before.text)) return fail(`after ${action.kind} the properties are broken (in the text, or glued to it)`, action, before, after, did);
			if (after.bodyStart && after.head < after.bodyStart) return fail(`after ${action.kind} the cursor is in the properties`, action, before, after, did);
			if (did) {
				const wrong = known(broke(did, before, after, ep.settings, past));
				if (wrong) return fail(wrong, action, before, after, did);
			}
			if (did?.between) past.push(did.between);
			past.push(after.text);
			if (look) {
				cm = cmOf();
				let wrong = known(looks(cm, ep.settings));
				if (wrong) { await allDrawn(); wrong = known(looks(cmOf(), ep.settings)); } // (once everything is drawn)
				if (wrong) return fail(wrong, action, before, after, did);
			}
		}
		// Undone step by step, the note is what it was.
		// (Its properties aren't undone with the text: a pin or colour stays.)
		const editor = getView().editor;
		for (let k = 0; k < 80 && bodyOf(cmOf().state.doc.toString()) !== bodyOf(start); k++) editor.undo();
		if (bodyOf(cmOf().state.doc.toString()) !== bodyOf(start)) return fail("undoing everything doesn't bring the note back", { kind: "undo all" }, { text: start }, note());
		return { trace };
	}

	// The shortest way to the same failure.
	const same = rule => rule.replace(/\([^)]*\)|"[^"]*"|-?\d+(, ?\d+)*/g, "#");
	async function shrink(ep, rule) {
		let best = ep;
		const still = async candidate => same((await play(candidate)).failure?.rule ?? "") === same(rule);
		const until = Date.now() + 14000;
		for (let k = best.actions.length - 1; k >= 0 && Date.now() < until; k--) {
			const candidate = { ...best, actions: best.actions.filter((_, i) => i !== k) };
			if (await still(candidate)) best = candidate;
		}
		for (let k = best.text.split("\n").length - 1; k >= (best.text.startsWith("---\n") ? best.text.split("\n").indexOf("---", 1) + 1 : 0) && Date.now() < until; k--) {
			const candidate = { ...best, text: best.text.split("\n").filter((_, i) => i !== k).join("\n") };
			if (await still(candidate)) best = candidate;
		}
		return best;
	}

	window.__monkey = {
		async open() {
			listen();
			const folder = PATH.split("/")[0];
			if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
			for (let k = 0; k < 20 && !app.vault.getAbstractFileByPath(PATH) && await app.vault.adapter.exists(PATH); k++) await sleep(200); // (just being trashed)
			const file = app.vault.getAbstractFileByPath(PATH) ?? await app.vault.create(PATH, "");
			if (document.body.hasClass("is-phone")) {
				await plugin().openNoteOnBoard(file);
				await sleep(2500);
				getView = () => [...(plugin().openNotes ?? [])].find(m => m.leaf?.view?.file?.path === PATH)?.leaf.view;
			} else {
				const old = new Set();
				app.workspace.iterateRootLeaves(l => { old.add(l); });
				let leaf = app.workspace.getLeaf("tab");
				if (old.has(leaf)) leaf = app.workspace.createLeafInParent(leaf.parent, leaf.parent.children.indexOf(leaf) + 1);
				await leaf.openFile(file, { state: { mode: "source", source: false } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await sleep(1200);
				getView = () => leaf.view;
			}
			const source = await app.vault.adapter.read(`${app.vault.configDir}/plugins/full-keep-mode/main.js`);
			CARD = loadBuild(source);
			this.saved = JSON.stringify(plugin().settings);
			cmOf();
			return true;
		},
		async close() {
			Object.assign(plugin().settings, JSON.parse(this.saved));
			plugin().refreshEditors();
			[...(plugin().openNotes ?? [])].forEach(m => m.close());
			const view = getView();
			if (view?.file?.path === PATH && !document.body.hasClass("is-phone")) view.leaf.detach();
			await sleep(400);
			const file = app.vault.getAbstractFileByPath(PATH);
			if (file) await app.vault.trash(file, true);
			return true;
		},
		// Sessions from `seed` on, for some seconds.
		async run(seed, seconds, corpus, look = true) {
			const until = Date.now() + seconds * 1000;
			const out = { next: seed, sessions: 0, steps: 0, failures: [] };
			while (Date.now() < until) {
				let trace = [], failure;
				try { ({ trace, failure } = await play(episode(out.next, corpus), { look })); } catch (e) {
					// The editor broke down: the rest in a new one.
					out.failures.push({ rule: `crash: ${e.message}`, seed: out.next++, settings: {}, step: 0, did: "?", before: { text: lastText }, after: { text: String(e.stack).slice(0, 600) } });
					out.crashed = true;
					return out;
				}
				out.sessions++;
				out.steps += trace.length;
				if (failure) out.failures.push(failure);
				out.next++;
			}
			return out;
		},
		// Just the notes these sessions make (to compare two builds).
		async traces(seeds, corpus) {
			const out = {};
			for (const seed of seeds) out[seed] = (await play(episode(seed, corpus), { look: false })).trace;
			return out;
		},
		async shrunk(seed, corpus) {
			const ep = episode(seed, corpus);
			const first = (await play(ep)).failure;
			if (!first) return null;
			const best = await shrink(ep, first.rule);
			const again = (await play(best)).failure ?? first;
			return { ...again, start: best.text, actions: best.actions };
		},
		replay: async ep => play(ep),
		episode,
		hangs,
	};
	return true;
})();
