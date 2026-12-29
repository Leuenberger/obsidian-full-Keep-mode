// The part of monkey.py --board that runs inside Obsidian: random people using a board of
// test notes, and after every single thing they do: each note has its card, the card shows
// what's in the note's file, a note opened is the right one, and what they didn't touch is
// as it was. (Needs lists.js and monkey.js on the page before it.)
(() => {
	const F = "Full Keep Mode tests";
	const plugin = () => app.plugins.plugins["full-keep-mode"];
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const UNIT = { useTab: true, tabSize: 4, text: "\t" };
	const TASK = /^([ \t]*)([-*+]) \[(.)\](?:\s(.*))?$/;
	const at = (list, f) => list[Math.min(list.length - 1, Math.floor(f * list.length))];
	let build = null, leaf = null;

	const until = async (what, ms = 4000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { const got = await what(); if (got) return got; }
		return null;
	};
	const files = () => app.vault.getMarkdownFiles().filter(f => f.path.startsWith(`${F}/Card `)).sort((a, b) => (a.path < b.path ? -1 : 1));
	const cards = () => [...leaf.view.containerEl.querySelectorAll(".fkm-card[data-path]")];
	const cardOf = file => cards().find(c => c.dataset.path === file.path);
	const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
	// Only the cards near the screen are drawn; the others are empty, at their place and as high.
	const drawn = card => card.childElementCount > 0;
	const near = (card, more) => { const q = card.getBoundingClientRect(); return q.bottom > -more && q.top < innerHeight + more; };
	// A note's card, scrolled to like someone would who wants it.
	const bring = async file => {
		const card = cardOf(file);
		if (card && !near(card, -80)) { card.scrollIntoView({ block: "center" }); await frames(); }
		return cardOf(file);
	};
	const popup = () => [...(plugin().openNotes ?? [])].pop() ?? null;
	const order = () => Math.round(Math.random() * 1e6);

	// What's wrong with the board now, or null.
	async function board(shown) {
		const want = shown ?? files();
		const have = cards().map(c => c.dataset.path).sort();
		if (have.join("|") !== want.map(f => f.path).sort().join("|")) return `the board shows ${have.length} cards instead of ${want.length}`;
		for (const file of want) {
			const text = await app.vault.read(file);
			const card = cardOf(file);
			if (!card) return "a card is gone";
			if (!drawn(card)) {
				if (near(card, 1000)) return "a card near the screen is empty";
				if (card.getBoundingClientRect().height < 30) return "an empty card has no height";
				continue;
			}
			const preview = build.cardPreview(text, UNIT, plugin().settings);
			const items = [...card.querySelectorAll(".fkm-card-item-text")].map(e => e.textContent);
			const expected = preview.items.filter(i => i.task).map(i => i.text);
			if (items.join("\n") !== expected.join("\n")) return `a card shows "${items.join(" / ").slice(0, 80)}" instead of "${expected.join(" / ").slice(0, 80)}"`;
			const ticked = parseInt(card.querySelector(".fkm-card-ticked")?.textContent.replace("+", "") ?? "0", 10);
			if (ticked !== preview.ticked) return `a card counts ${ticked} ticked items instead of ${preview.ticked}`;
			const title = card.querySelector(".fkm-card-title")?.textContent ?? "";
			if (title !== plugin().titleOf(file)) return `a card's title is "${title}" instead of "${plugin().titleOf(file)}"`;
			const color = plugin().frontmatterOf(file).keep_color;
			if (color && !card.hasClass(`fkm-color-${color}`)) return `a ${color} note's card isn't`;
			if (card.querySelector(".fkm-card-pin")?.hasClass("is-pinned") !== plugin().isPinned(file) && card.querySelector(".fkm-card-pin")) return "a card's pin is wrong";
		}
		if (document.querySelectorAll(".fkm-drag-ghost").length) return "a dragged card's copy stays";
		return null;
	}

	async function open(file) {
		const card = await bring(file);
		if (!card) return "no card to open";
		if (!drawn(card)) return "a card scrolled to is empty";
		card.click();
		const m = await until(() => { const p = popup(); return p?.leaf?.view?.file?.path === file.path && p.leaf.view.editor?.cm ? p : null; });
		if (!m) return `clicking a card opens ${popup()?.leaf?.view?.file?.path ?? "nothing"} instead of ${file.path}`;
		await sleep(250);
		const shows = m.leaf.view.editor.cm.state.doc.toString();
		const is = await app.vault.read(file);
		if (shows !== is) return `the note opened shows other text than its file`;
		// Drawn right from the start (the pop-up's editor had the note loaded out of sight).
		const hang = window.__monkey.hangs(m.leaf.view.editor.cm);
		if (hang) return `the note opened: ${hang}`;
		return null;
	}
	async function close() {
		popup()?.close();
		await until(() => !popup() && !document.querySelector(".fkm-note-modal"), 2500);
		return document.querySelector(".fkm-note-modal") ? "the pop-up doesn't close" : null;
	}
	// The editor of the pop-up, only if it shows that test note.
	const editorOf = file => {
		const view = popup()?.leaf?.view;
		if (!file.path.startsWith(`${F}/Card `) || view?.file?.path !== file.path) throw new Error("Not the test note: stopping.");
		return view.editor.cm;
	};
	const saved = async (file, text) => ((await until(async () => (await app.vault.read(file)) === text, 5000)) ? null : "what was changed in the note isn't in its file");

	// Ticked by the rules: its sub-items along; unticked: the ones it's under, too.
	function ticked(text, n) {
		const lines = text.split("\n");
		const depth = l => { const m = TASK.exec(l); const t = (m[1].match(/\t/g) ?? []).length; return t + Math.ceil((m[1].length - t) / 4); };
		const set = (i, on) => { lines[i] = lines[i].replace(/\[.\]/, on ? "[x]" : "[ ]"); };
		set(n, true);
		for (let i = n + 1; i < lines.length; i++) {
			if (!TASK.test(lines[i])) { if (lines[i].trim() || !/^[ \t]/.test(lines[i])) { if (!lines[i].trim()) break; } continue; }
			if (depth(lines[i]) <= depth(lines[n])) break;
			set(i, true);
		}
		return lines.join("\n");
	}

	const DO = { look: 4, scroll: 5, type: 6, tickOpen: 4, tickCard: 6, pin: 2, color: 2, outside: 4, outsideOpen: 4, switch: 3, drag: 3, search: 2, newNote: 2, tab: 1, rename: 1, newTitled: 3, propsTyping: 3, link: 5,
		retitle: 2, retitleElsewhere: 2, outsideRename: 2, outsideDelete: 1, comeBack: 2 };
	const gone = new Set(); // notes another device renamed away or deleted: they never come back here
	// A note's text: its properties first and whole, nothing glued to a "---" ("" if not).
	const broken = text => {
		if (/^(?:keep_\w+|tags):/m.test(text.replace(/^---\n[\s\S]*?\n---\n/, ""))) return "properties ended up in the note's text";
		if (/\S---$/m.test(text)) return "text got glued to a \"---\"";
		return "";
	};
	const KINDS = Object.entries(DO).flatMap(([kind, weight]) => Array(weight).fill(kind));
	const note = r => window.__monkey.episode(Math.floor(r() * 1e9)).text.replace(/^---\n[\s\S]*?\n---\n/, "");
	const withOrder = text => `---\nkeep_order: ${order()}\n---\n${text}`;

	// Does one thing; what went wrong, or null.
	async function act(kind, r) {
		const p = plugin();
		const all = files();
		const file = at(all, r());
		const other = at(all.filter(f => f !== file), r());
		const before = new Map();
		for (const f of all) before.set(f.path, await app.vault.read(f));
		const untouched = async (...but) => {
			for (const f of all) if (!but.includes(f) && (await app.vault.read(f)) !== before.get(f.path)) return `${kind}: another note changed`;
			return null;
		};
		for (const path of gone) if (await app.vault.adapter.exists(path)) return `a note renamed or deleted on another device came back (${path})`;
		switch (kind) {
			case "look": return await open(file) ?? await close() ?? await untouched();
			case "scroll": {
				const el = leaf.view.containerEl.querySelector(".fkm-board");
				const empty = new Map(cards().filter(c => !drawn(c)).map(c => [c, c.getBoundingClientRect().height]));
				for (let k = 0; k < 4; k++) {
					const by = at([-1500, -600, -200, 200, 600, 1500, null], r());
					el.scrollTop = by === null ? r() * el.scrollHeight : el.scrollTop + by;
					await frames();
					if (cards().some(c => near(c, 0) && !drawn(c))) return "a card on screen is empty";
				}
				for (const [c, height] of empty) if (c.isConnected && drawn(c) && Math.abs(c.getBoundingClientRect().height - height) > 0.6) return `a card's height changes as it's drawn (${height} to ${c.getBoundingClientRect().height})`;
				if (cards().filter(drawn).length > 150) return "cards far away stay drawn";
				return await untouched();
			}
			case "type": {
				const wrong = await open(file);
				if (wrong) return wrong;
				const cm = editorOf(file);
				const rows = [...cm.contentDOM.querySelectorAll(".cm-line")].filter(el => el.getBoundingClientRect().height > 2);
				cm.focus();
				if (rows.length) cm.dispatch({ selection: { anchor: cm.state.doc.lineAt(cm.posAtDOM(at(rows, r()))).to }, userEvent: "select.pointer" });
				if (r() < 0.4) cm.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
				cm.dispatch(cm.state.replaceSelection("typed"), { userEvent: "input.type" });
				const text = cm.state.doc.toString();
				if (!text.includes("typed")) return "what's typed isn't there";
				await sleep(r() < 0.5 ? 30 : 600);
				return await close() ?? await saved(file, text) ?? await untouched(file);
			}
			case "tickOpen": {
				const wrong = await open(file);
				if (wrong) return wrong;
				const cm = editorOf(file);
				const boxes = [...cm.contentDOM.querySelectorAll("input.task-list-item-checkbox:not([disabled])")];
				if (boxes.length) at(boxes, r()).click();
				await sleep(60);
				const text = cm.state.doc.toString();
				return await close() ?? await saved(file, text) ?? await untouched(file);
			}
			case "tickCard": {
				const card = await bring(file);
				const boxes = [...card.querySelectorAll(".fkm-card-check")];
				if (!boxes.length) return null;
				const n = Math.min(boxes.length - 1, Math.floor(r() * boxes.length));
				const text = before.get(file.path);
				const front = (text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "").split("\n").length - 1;
				const line = build.cardPreview(text, UNIT, p.settings).items.filter(i => i.task)[n].line + front;
				boxes[n].click();
				const plain = t => t.replace(/\[\S\]/g, "[x]").replace(/\](?:\s|$)/gm, "] ");
				const want = plain(ticked(text, line));
				const ok = await until(async () => plain(await app.vault.read(file)) === want, 2500);
				if (!ok) return "ticking on a card doesn't tick just that item and what's under it";
				return popup() ? "ticking on a card opens the note" : await untouched(file);
			}
			case "pin": {
				const was = p.isPinned(file);
				const button = (await bring(file)).querySelector(".fkm-card-pin");
				if (button) button.click(); else await p.togglePin({ file });
				if (!await until(() => p.isPinned(file) !== was)) return "pinning doesn't pin";
				return await untouched(file);
			}
			case "color": await p.setColor(file, at(["blue", "red", "yellow", null], r())); await sleep(300); return await untouched(file);
			// Another device changed it (sync).
			case "outside": await app.vault.modify(file, withOrder(note(r))); return await untouched(file);
			case "outsideOpen": {
				const wrong = await open(file);
				if (wrong) return wrong;
				const text = withOrder(note(r));
				await app.vault.modify(file, text);
				await sleep(r() < 0.5 ? 100 : 1500);
				const shows = editorOf(file).state.doc.toString();
				if (shows !== text && !await until(() => editorOf(file).state.doc.toString() === text, 2500)) return "a change from another device doesn't show in the open note";
				return await close() ?? await saved(file, text) ?? await untouched(file);
			}
			case "link": {
				// From note to note through links and back, with typing, and changes from another device,
				// in between; the notes linked to wait behind the open one (ready or not yet).
				const third = at(all.filter(f => f !== file && f !== other), r()) ?? file;
				const to = f => `[[${f.basename}]]`;
				for (const [f, links] of [[file, `${to(other)} ${to(third)}`], [other, `${to(third)} ${to(file)}`]]) await app.vault.modify(f, before.get(f.path).replace(/\n*$/, "\n\n") + `Links ${links}\n`);
				await sleep(400);
				const wrong = await open(file);
				if (wrong) return wrong;
				await sleep(at([0, 300, 1500, 3000], r()));
				const texts = new Map();
				const type = async f => {
					const cm = editorOf(f);
					cm.focus();
					cm.dispatch({ changes: { from: cm.state.doc.length, insert: " typed" }, selection: { anchor: cm.state.doc.length + 6 }, userEvent: "input.type" });
					texts.set(f, cm.state.doc.toString());
				};
				const there = async (f, how) => {
					if (!await until(() => popup()?.file === f && popup().leaf?.view?.file === f && !popup().leaf.containerEl.hasClass("fkm-waiting"), 4000)) return `${how} shows ${popup()?.leaf?.view?.file?.path ?? "nothing"} instead of ${f.path}`;
					await sleep(120);
					const m = popup();
					const shown = [...m.contentEl.querySelectorAll(":scope > .workspace-leaf")].filter(el => !el.hasClass("fkm-waiting"));
					if (shown.length !== 1 || shown[0] !== m.leaf.containerEl) return `${how}: ${shown.length} notes on top of each other`;
					const q = m.leaf.containerEl.getBoundingClientRect();
					if (!m.leaf.containerEl.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2))) return `${how}: another note is in front`;
					const color = p.frontmatterOf(f).keep_color;
					if (["blue", "red", "yellow"].some(c => m.modalEl.hasClass(`fkm-color-${c}`) !== (c === color))) return `${how}: the pop-up has another note's colour`;
					const text = editorOf(f).state.doc.toString();
					if (!await until(async () => (await app.vault.read(f)) === editorOf(f).state.doc.toString(), 4000)) return `${how}: the note shows other text than its file`;
					if (texts.has(f) && text !== texts.get(f)) return `${how}: what was typed there is gone`;
					return window.__monkey.hangs(editorOf(f)) && `${how}: ${window.__monkey.hangs(editorOf(f))}` || null;
				};
				if (r() < 0.4) await type(file);
				if (r() < 0.25) { // another device changes the linked note while it waits
					const text = (await app.vault.read(other)) + "changed elsewhere\n";
					await app.vault.modify(other, text);
					texts.set(other, text);
					await sleep(at([50, 700], r()));
				}
				const go = f => void app.workspace.openLinkText(f.basename, popup().file.path, false);
				go(other);
				if (r() < 0.2) go(other); // (a double tap)
				let bad = await there(other, "a link");
				if (bad) return bad;
				if (r() < 0.5) await type(other);
				if (third !== file && r() < 0.5) {
					go(third);
					bad = await there(third, "a second link");
					if (bad) return bad;
					popup().close();
					bad = await there(other, "back from the second link");
					if (bad) return bad;
				}
				if (r() < 0.8) {
					popup().close();
					bad = await there(file, "back");
					if (bad) return bad;
				} else popup().closeForGood();
				bad = await close();
				if (bad) return bad;
				for (const [f, text] of texts) if (await saved(f, text)) return "what was typed before following a link isn't in its file";
				if (document.querySelector(".fkm-popup-holder .fkm-waiting")) return "a note stays marked as waiting behind another";
				// (Without the links again: a note renamed later on would rightly change the ones that link to it.)
				for (const f of new Set([file, other, third])) await app.vault.modify(f, before.get(f.path));
				await sleep(600);
				return await untouched();
			}
			case "switch": {
				const wrong = await open(file) ?? await close();
				if (wrong) return wrong;
				return await open(other) ?? await close() ?? await untouched();
			}
			case "drag": {
				await p.moveNote(file.path, other.path);
				await sleep(400);
				const body = t => t.replace(/^---\n[\s\S]*?\n---\n/, "");
				for (const f of all) if (body(await app.vault.read(f)) !== body(before.get(f.path))) return "moving a card changed a note's text";
				return null;
			}
			case "search": {
				const word = at((before.get(file.path).match(/[a-zA-Z0-9]{2,}/g) ?? ["milk"]), r());
				await p.setFilter({ text: word });
				await sleep(700);
				const matches = [];
				for (const f of all) if ([p.titleOf(f), f.basename, ...p.labelsOf(f), before.get(f.path)].join("\n").toLowerCase().includes(word.toLowerCase())) matches.push(f);
				const wrong = await until(async () => !(await board(matches)), 2500) ? null : `searching "${word}": ${await board(matches)}`;
				await p.setFilter({ text: "" });
				return wrong;
			}
			case "newNote": {
				const n = app.vault.getMarkdownFiles().length;
				await p.newNote({ list: r() < 0.5 });
				await sleep(900);
				const wrong = await close();
				if (wrong) return wrong;
				return await until(() => app.vault.getMarkdownFiles().length === n, 3000) ? await untouched() : "a new note closed untouched stays";
			}
			case "tab": {
				const tab = app.workspace.createLeafInParent(leaf.parent, leaf.parent.children.length);
				await sleep(150);
				await app.vault.modify(file, withOrder(note(r)));
				await sleep(300);
				tab.detach();
				app.workspace.setActiveLeaf(leaf, { focus: true });
				return await untouched(file);
			}
			case "rename": {
				const to = `${F}/Card ${Math.floor(r() * 1e6)}.md`;
				await app.fileManager.renameFile(file, to);
				await sleep(400);
				return null;
			}
			case "newTitled": {
				// A new note: a title, Enter, and right away typing or pasting its text.
				await p.newNote({ list: r() < 0.5 });
				const m = await until(() => { const x = popup(); return x?.leaf?.view?.editor?.cm ? x : null; });
				if (!m) return "a new note doesn't open";
				await sleep(400);
				const view = m.leaf.view;
				const made = view.file;
				if (made.path.startsWith(`${F}/Card `)) return null;
				const title = `Monkey new ${Math.floor(r() * 1e6)}`;
				const el = view.contentEl.querySelector(".fkm-title");
				if (!el) return "a new note has no title field";
				el.focus();
				el.textContent = title;
				el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
				el.blur();
				await sleep(at([0, 0, 20, 60, 150, 400], r()));
				const cm = view.editor.cm;
				if (view.file !== made) throw new Error("Not the new test note: stopping.");
				const typed = r() < 0.5 ? "Typed words" : "Pasted one\nPasted two";
				if (typed.includes("\n")) {
					const data = new DataTransfer();
					data.setData("text/plain", typed);
					cm.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
				} else cm.dispatch(cm.state.replaceSelection(typed), { userEvent: "input.type" });
				await sleep(1200);
				const wrong = await close();
				await sleep(500);
				const text = await app.vault.read(made);
				await app.vault.trash(made, true);
				if (wrong) return wrong;
				if (!text.startsWith(`---\nkeep_title: ${title}\n---\n`)) return `a new note's title didn't make its properties the first thing in it (${JSON.stringify(text.slice(0, 60))})`;
				if (!text.slice(text.indexOf("\n---\n") + 5).replace(/^- \[ \] /, "").startsWith(typed.split("\n")[0])) return `what's typed in a new note right after its title isn't right under the properties (${JSON.stringify(text.slice(0, 90))})`;
				return broken(text) || await untouched();
			}
			case "retitle": {
				// A new title renames the note's file (as far as a file name can hold it).
				const wrong = await open(file);
				if (wrong) return wrong;
				const title = `Card ${Math.floor(r() * 1e6)}/${Math.floor(r() * 100)}`;
				await p.setTitle(file, title);
				await sleep(400);
				if (!file.basename.startsWith(p.nameFor(title))) return `a new title didn't rename the note (${file.basename} for "${title}")`;
				// (Obsidian reads the properties back a moment after they're saved.)
				if (!await until(() => p.titleOf(file) === title, 2500)) return `a new title isn't the note's title ("${p.titleOf(file)}" instead of "${title}")`;
				return await close() ?? await untouched(file);
			}
			case "retitleElsewhere": {
				// Another device changed the title but not the file's name (an older version of the
				// plugin does): it comes with the sync, and the name follows here - one note, all its text.
				const text = await app.vault.read(file);
				const title = `Card ${Math.floor(r() * 1e6)} elsewhere`;
				const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
				const props = text.slice(0, text.length - body.length).split("\n").slice(1, -2).filter(line => !line.startsWith("keep_title:"));
				const now = ["---", `keep_title: ${title}`, ...props, "---", ""].join("\n") + body;
				const usual = p.followAfter;
				p.followAfter = 600;
				try {
					await app.vault.adapter.write(file.path, now, { ctime: file.stat.ctime, mtime: Date.now() });
					if (!await until(() => file.basename === title, 8000)) return `a title changed on another device didn't rename the note (${file.basename} for "${title}")`;
				} finally {
					p.followAfter = usual;
				}
				if (await app.vault.read(file) !== now) return "a note renamed after its title lost or changed text";
				return await untouched(file);
			}
			case "comeBack": {
				// Renamed here while another device still had changes of it: it comes back there under
				// its former name (Obsidian Sync) - the changes go into the note, the copy goes.
				const was = file.path;
				const text = await app.vault.read(file);
				await p.setTitle(file, `Card ${Math.floor(r() * 1e6)} renamed`);
				await sleep(500);
				if (file.path === was) return "a new title didn't rename the note";
				// (written as Obsidian Sync does: with the note's creation time)
				await app.vault.adapter.write(was, text.replace(/\n*$/, "\n") + "- [ ] changed elsewhere\n", { ctime: file.stat.ctime, mtime: Date.now() });
				if (!await until(async () => !(await app.vault.adapter.exists(was)), 9000)) return "a note that came back under its former name stays a second copy";
				if (!(await app.vault.read(file)).includes("changed elsewhere")) return "what was changed on the other device got lost";
				return await untouched(file);
			}
			case "outsideRename": case "outsideDelete": {
				// Another device renamed or deleted it (Obsidian Sync does it underneath), maybe while
				// its note waited in the pop-up's editors; afterwards they're used for other notes.
				const wrong = r() < 0.5 ? await open(file) ?? await close() : null;
				if (wrong) return wrong;
				const path = file.path;
				if (kind === "outsideRename") await app.vault.adapter.rename(path, `${F}/Card ${Math.floor(r() * 1e6)}.md`);
				else await app.vault.adapter.remove(path);
				gone.add(path);
				await sleep(1200);
				for (const f of files().slice(0, 4)) {
					const w = await open(f) ?? await close();
					if (w) return w;
				}
				if (kind === "outsideDelete") await app.vault.create(`${F}/Card ${Math.floor(r() * 1e6)}.md`, withOrder(note(r))); // (enough cards)
				await sleep(600);
				return await app.vault.adapter.exists(path) ? `a note ${kind === "outsideRename" ? "renamed" : "deleted"} on another device came back` : null;
			}
			case "propsTyping": {
				// The note's colour, pin or a label changed while what's typed isn't saved yet.
				const wrong = await open(file);
				if (wrong) return wrong;
				const cm = editorOf(file);
				cm.focus();
				const end = cm.state.doc.length;
				cm.dispatch({ selection: { anchor: end }, userEvent: "select.pointer" });
				cm.dispatch(cm.state.replaceSelection(" typed"), { userEvent: "input.type" });
				const view = popup().leaf.view;
				const change = at([() => p.setColor(file, at(["blue", "red", null], r())), () => p.togglePin(view), () => p.setLabel(file, "Lbl", r() < 0.5)], r());
				await change();
				const text = cm.state.doc.toString();
				if (!text.includes(" typed")) return "changing a note's properties lost what was just typed";
				return await close() ?? await saved(file, text) ?? (broken(text) || await untouched(file));
			}
		}
		return null;
	}

	window.__monkeyBoard = {
		async open(base, notes = 7) {
			gone.clear(); // (the cards are made anew)
			if (!app.vault.getAbstractFileByPath(F)) await app.vault.createFolder(F);
			for (const f of files()) await app.vault.trash(f, true);
			for (let k = 1; k <= notes; k++) await app.vault.create(`${F}/Card ${k}.md`, withOrder(window.__monkey.episode(k * 77).text.replace(/^---\n[\s\S]*?\n---\n/, "")));
			const path = `${F}/board.base`;
			let file = app.vault.getAbstractFileByPath(path);
			if (file) await app.vault.modify(file, base); else file = await app.vault.create(path, base);
			const old = new Set();
			app.workspace.iterateRootLeaves(l => { old.add(l); });
			leaf = app.workspace.getLeaf("tab");
			if (old.has(leaf)) leaf = app.workspace.createLeafInParent(leaf.parent, leaf.parent.children.indexOf(leaf) + 1);
			await leaf.openFile(file);
			app.workspace.setActiveLeaf(leaf, { focus: true });
			await sleep(2500);
			build = loadBuild(await app.vault.adapter.read(`${app.vault.configDir}/plugins/full-keep-mode/main.js`));
			return await board();
		},
		async run(seed, seconds) {
			const out = { next: seed, steps: 0, failures: [] };
			const errors = [];
			// (Obsidian's own, harmless: a note deleted while a pop-up, which is in no tab group, shows it.)
			const onError = e => { const text = String(e.message ?? e.reason?.stack ?? e.reason).slice(0, 300); if (!/reading 'children'/.test(text)) errors.push(text); };
			window.addEventListener("error", onError);
			window.addEventListener("unhandledrejection", onError);
			try {
				for (const end = Date.now() + seconds * 1000; Date.now() < end; out.next++) {
					let s = out.next | 0;
					const r = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
					const kind = at(KINDS, r());
					let wrong;
					try { wrong = await act(kind, r); } catch (e) { wrong = `exception: ${e.message}`; }
					out.steps++;
					wrong = wrong ?? (errors.length ? `error: ${errors.splice(0)[0]}` : null) ?? (await until(async () => !(await board()), 4000) ? null : await board());
					if (wrong) {
						out.failures.push({ rule: wrong, seed: out.next, kind });
						await close();
						await plugin().setFilter({ text: "" });
						await sleep(1500);
					}
				}
			} finally {
				window.removeEventListener("error", onError);
				window.removeEventListener("unhandledrejection", onError);
			}
			return out;
		},
		async close() {
			await close();
			await plugin().setFilter({ text: "" });
			leaf.detach();
			await sleep(300);
			const folder = app.vault.getAbstractFileByPath(F);
			if (folder) { for (const f of [...folder.children]) await app.vault.trash(f, true); await app.vault.trash(folder, true); }
			return true;
		},
	};
	return true;
})();
