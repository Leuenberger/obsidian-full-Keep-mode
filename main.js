/*
 * Full Keep Mode - the Google Keep experience in Obsidian.
 *
 * Notes and the board (with the Keep Bases View plugin, which draws the cards):
 *  - Pin and colour buttons in every note's top bar (also in the Keep pop-up).
 *  - A "Take a note…" bar on the board; the new note opens in the Keep pop-up and
 *    is thrown away if it's closed untouched.
 *  - Drag cards to reorder them - with the mouse, or hold and drag on a phone.
 *  - A command that sets up a ready-made Keep board.
 *
 * Checklists that behave like Google Keep's:
 *  - Ticked items drop below a "N ticked items" divider; unticking moves them back.
 *  - A ticked sub-item of an unticked item is shown in the ticked section under a
 *    faded "ghost" copy of its parent (the note itself keeps it under the parent).
 *  - Ticking an item ticks its sub-items too.
 *  - Drag the grip in front of an item to reorder it, or sideways to indent or
 *    outdent it - with a mouse or a finger. Two levels, like Keep (configurable).
 *  - Items that span several lines are lined up with the item's text.
 *  - Undo / redo buttons in the note's top bar.
 *
 * Works in the editor (Live Preview and Source mode), not in Reading view.
 * Plain JavaScript (CommonJS), no build step.
 */
"use strict";

const obsidian = require("obsidian");
const { EditorView, Decoration, WidgetType, ViewPlugin, keymap } = require("@codemirror/view");
const { EditorState, EditorSelection, ChangeSet, StateField, StateEffect, Annotation, Prec, Transaction, Text } = require("@codemirror/state");
const { isolateHistory } = require("@codemirror/commands");
const { syntaxTree } = require("@codemirror/language");

const DEFAULT_SETTINGS = {
	sinkTicked: true, // move ticked items below the divider
	ghostParents: true, // ticked sub-items of unticked items go to the ticked section
	tickSubItems: true, // ticking an item ticks its sub-items
	dragHandles: true,
	maxIndent: 1, // levels of indentation below the top level (1 = like Keep, 0 = unlimited)
	alignExtraLines: true,
	undoButtons: true,
	// notes and board
	hideProperties: true, // like Keep: no properties above the note
	keepTitles: true, // show keep_title (e.g. "Sept/Oct 2026") instead of the file name
	noteFooter: true, // labels and "Edited ..." below the note
	pinButton: true,
	colorButton: true,
	archiveButton: true,
	reminders: true,
	takeANote: true,
	boardAsHome: true, // open the board at start (and, on phones, in empty tabs), like Keep
	searchBar: true, // always-visible search bar on the board
	labelsSidebar: true, // Keep's side menu: Notes, Reminders, labels, Archive
	dragCards: true,
	firedReminders: {}, // path -> reminder time already shown (so each one fires once)
	tickPlaces: {}, // path -> ticked item -> the unticked item it was after (Keep puts it back there)
	firstUsed: 0, // when the plugin was first used, for asking once for a star on GitHub
	importedAt: 0, // when notes were last imported from Keep (the star is asked a week later)
	starAsked: false,
	renames: [], // notes renamed lately: { from, to, at } (see watchRenames)
};

const REPO_URL = "https://github.com/Leuenberger/obsidian-full-Keep-mode";
const KOFI_URL = "https://ko-fi.com/gabrielleuenberger";
const DAY = 24 * 60 * 60 * 1000;
const STAR_ASK_AFTER_IMPORT = 7 * DAY; // a week after importing notes from Keep
const STAR_ASK_AFTER = 14 * DAY; // or after two weeks of use, without an import

// A note can opt out of the checklist features with this property set to false.
const OPT_OUT_PROPERTY = "full-keep-mode";

// Note properties, shared with the Keep Bases View plugin (which draws the board).
const PIN_PROPERTY = "keep_pinned";
// Keep's pin: a pushpin, outlined, and filled when the note is pinned (24 px grid).
const PIN_ICON = "fkm-pin";
const PINNED_ICON = "fkm-pin-filled";
const PIN_SHAPE = "M7 2h10a1 1 0 0 1 0 2h-1v5c0 1.66 1.34 3 3 3v2h-6v7l-1 1-1-1v-7H5v-2c1.66 0 3-1.34 3-3V4H7a1 1 0 0 1 0-2z";
const PIN_HOLE = "M10 4h4v5c0 1.12.37 2.16 1 3H9c.63-.84 1-1.88 1-3V4z";
const COLOR_PROPERTY = "keep_color";
const ORDER_PROPERTY = "keep_order"; // position on the board; higher = further up
const ARCHIVE_PROPERTY = "keep_archived"; // true = archived (the tag #archived counts too)
const REMINDER_PROPERTY = "keep_reminder"; // local date and time, "YYYY-MM-DDTHH:mm"
const CREATED_PROPERTY = "keep_created"; // when the note was created in Keep (imported notes)
const TITLE_PROPERTY = "keep_title"; // the Keep title, when the file name can't hold it (e.g. "Sept/Oct 2026")
const ARCHIVE_TAG = "archived";
const BOARD_VIEW = "keep-board"; // the board's view type in .base files
// Settings that belong to one device rather than the vault (kept out of the synced data.json).
const DEVICE_SETTINGS = [];

// How often notes are opened on this device (see countUse).
const USES_KEY = "full-keep-mode-uses";
const USES_HALF = 14 * 24 * 60 * 60 * 1000; // ms after which a visit counts half
const USES_KEPT = 100; // notes
const MOST_USED_READY = 4; // so many of the notes used most are ready to open
const LINKED_READY = { phone: 4, computer: 8 }; // so many notes the open one links to
const LABELS_VIEW = "full-keep-mode-labels";
const COLORS = [
	{ id: null, name: "Default" },
	{ id: "red", name: "Coral", hex: "#f28b82" },
	{ id: "orange", name: "Peach", hex: "#fbbc04" },
	{ id: "yellow", name: "Sand", hex: "#fff475" },
	{ id: "green", name: "Mint", hex: "#ccff90" },
	{ id: "cyan", name: "Sage", hex: "#a7ffeb" },
	{ id: "blue", name: "Fog", hex: "#cbf0f8" },
	{ id: "cerulean", name: "Storm", hex: "#aecbfa" },
	{ id: "purple", name: "Dusk", hex: "#d7aefb" },
	{ id: "pink", name: "Blossom", hex: "#fdcfe8" },
	{ id: "brown", name: "Clay", hex: "#e6c9a8" },
	{ id: "gray", name: "Chalk", hex: "#e8eaed" },
];
// Keep's colour names (in exports) -> ours.
const KEEP_COLORS = {
	RED: "red", ORANGE: "orange", YELLOW: "yellow", GREEN: "green", TEAL: "cyan", BLUE: "blue",
	CERULEAN: "cerulean", PURPLE: "purple", PINK: "pink", BROWN: "brown", GRAY: "gray",
};

// ----- Keep's text as Markdown that looks exactly like it did in Keep -----------------------
// Keep's text is plain text. As Markdown, a line starting with "# ", "> " or "1. ", a "$",
// "*", "`", "[" or "<b>" would turn into a heading, quote, list, maths, emphasis, code, a
// link or HTML. Those characters are escaped (web addresses stay as they are), and leading
// spaces stay spaces (not a code block). Keep's own formatting - bold, italic, underline,
// strikethrough and its two heading sizes - comes from Takeout's HTML.

const WEB_ADDRESS_RE = /(?:https?:\/\/|www\.)[^\s<>]+/g;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

// Text within a line, with Markdown's special characters escaped; web addresses as they are.
// `before` and `after`: the text around it on the line (a piece between formatting).
function escapeKeepText(text, before = "", after = "") {
	const full = before + text + after;
	const addresses = [...full.matchAll(WEB_ADDRESS_RE)].map(m => [m.index, m.index + m[0].length]);
	let out = "";
	let a = 0;
	for (let i = before.length; i < before.length + text.length; i++) {
		while (a < addresses.length && addresses[a][1] <= i) a++;
		const c = full[i];
		if (a < addresses.length && addresses[a][0] <= i) {
			out += c;
			continue;
		}
		const prev = full[i - 1] ?? "";
		const next = full[i + 1] ?? "";
		if ("\\`*$[~".includes(c)) out += "\\" + c;
		else if (c === "_" && !(WORD_CHAR_RE.test(prev) && WORD_CHAR_RE.test(next))) out += "\\_"; // emphasis, not a_word
		else if (c === "<" && /[A-Za-z/!?]/.test(next)) out += "\\<"; // HTML, <https://...>
		else if (c === "#" && (!prev || /\s/.test(prev)) && next && !/[\s#]/.test(next)) out += "\\#"; // a tag
		else if (c === "&" && /^&(#\d+|#x[0-9a-f]+|\w+);/i.test(full.slice(i))) out += "\\&"; // an entity
		else if ((c === "=" && full.includes("==")) || (c === "%" && full.includes("%%"))) out += "\\" + c; // highlight, comment
		else if (c === "^" && /^\^[\w-]+$/.test(full.slice(i)) && /\s/.test(prev)) out += "\\^"; // a block id
		else out += c;
	}
	return out;
}

// A whole line: also what Markdown reads at the start of a line (heading, quote, list,
// divider), and leading spaces kept as spaces.
function keepLine(markdown) {
	const lead = markdown.match(/^[ \t]*/)[0];
	let body = markdown.slice(lead.length);
	if (!body) return "";
	// (a line of only "-" or "=" is a divider, or underlines the line above into a heading)
	if (/^(#{1,6}|>|[-+](?=\s|$))/.test(body) || /^[-=][ =-]*$/.test(body)) body = "\\" + body;
	else body = body.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
	return lead.replace(/\t/g, "    ").replace(/ /g, "\u00a0") + body;
}

function keepTextToMarkdown(text) {
	return String(text ?? "").split("\n").map(line => keepLine(escapeKeepText(line))).join("\n");
}

// Keep's formatted text (Takeout's HTML) as Markdown. Null if its text isn't exactly
// `plain` (Keep's plain text of the same note): then the plain text is used.
function keepHtmlToMarkdown(html, plain) {
	if (!html || typeof DOMParser === "undefined") return null;
	const body = new DOMParser().parseFromString(html, "text/html").body;
	// The text as runs of one style, with the ends of lines.
	const tokens = [];
	const walk = (node, style) => {
		for (const child of node.childNodes) {
			if (child.nodeType === Node.TEXT_NODE) {
				if (child.data) tokens.push({ text: child.data, ...style });
				continue;
			}
			if (!(child instanceof HTMLElement)) continue;
			const tag = child.tagName;
			if (tag === "BR") {
				tokens.push({ br: true });
				continue;
			}
			const css = child.style;
			const weight = css.fontWeight === "bold" ? 700 : Number(css.fontWeight) || 0;
			const next = {
				...style,
				bold: style.bold || tag === "B" || tag === "STRONG" || weight >= 600,
				italic: style.italic || tag === "I" || tag === "EM" || css.fontStyle === "italic",
				under: style.under || tag === "U" || /underline/.test(css.textDecoration),
				strike: style.strike || tag === "S" || tag === "DEL" || /line-through/.test(css.textDecoration),
			};
			const block = /^(P|DIV|H[1-6]|LI)$/.test(tag);
			if (block && tokens.length && !tokens[tokens.length - 1].end) tokens.push({ end: true });
			if (/^H[1-6]$/.test(tag)) next.heading = Number(tag[1]);
			walk(child, next);
			if (block) tokens.push({ end: true, heading: next.heading });
		}
	};
	walk(body, { bold: false, italic: false, under: false, strike: false, heading: 0 });
	// Lines: a block's end ends a line; a line break too, except right before a block's end.
	const lines = [];
	let runs = [];
	tokens.forEach((t, i) => {
		if (t.br && tokens[i + 1]?.end) return;
		if (t.br || t.end) {
			lines.push({ runs, heading: t.heading ?? 0 });
			runs = [];
		} else runs.push(t);
	});
	if (runs.length) lines.push({ runs, heading: 0 });
	const normal = text => text.replace(/\u00a0/g, " ").split("\n").map(l => l.trimEnd()).join("\n").replace(/\n+$/, "");
	if (normal(lines.map(l => l.runs.map(r => r.text).join("")).join("\n")) !== normal(String(plain ?? ""))) return null;

	const same = (a, b) => a.bold === b.bold && a.italic === b.italic && a.under === b.under && a.strike === b.strike;
	const isSpace = c => !c || /\s/.test(c);
	const isPunct = c => /[\p{P}\p{S}]/u.test(c);
	return lines.map(({ runs: raw, heading }) => {
		const merged = [];
		for (const r of raw) {
			const prev = merged[merged.length - 1];
			if (prev && same(prev, r)) prev.text += r.text;
			else merged.push({ ...r });
		}
		let out = "";
		const lineText = merged.map(r => r.text).join("");
		let at = 0; // where the piece starts in the line
		merged.forEach((r, i) => {
			const start = at;
			at += r.text.length;
			const around = (from, to) => [lineText.slice(0, from), lineText.slice(to)];
			const core = r.text.trim();
			const under = r.under && !/^(https?:\/\/|www\.)\S+$/.test(core); // Keep underlines links
			if (!core || !(r.bold || r.italic || under || r.strike)) {
				out += escapeKeepText(r.text, ...around(start, at));
				return;
			}
			const lead = r.text.slice(0, r.text.indexOf(core));
			const trail = r.text.slice(lead.length + core.length);
			const coreFrom = start + lead.length;
			let md = escapeKeepText(core, ...around(coreFrom, coreFrom + core.length));
			if (under) md = `<u>${md}</u>`;
			// Markdown's ** and * only work next to some characters, and not right after
			// another piece's ("**a****b**"): else HTML's <b>, <i>, <s>.
			const before = lead ? " " : out.slice(-1);
			const after = trail ? " " : (merged[i + 1]?.text ?? "")[0] ?? "";
			const opens = !isPunct(md[0]) || isSpace(before) || isPunct(before);
			const closes = !isPunct(md[md.length - 1]) || isSpace(after) || isPunct(after);
			const marks = opens && closes && !(!lead && /[*~>]$/.test(out));
			if (r.strike) md = marks ? `~~${md}~~` : `<s>${md}</s>`;
			if (r.italic) md = marks ? `*${md}*` : `<i>${md}</i>`;
			if (r.bold) md = marks ? `**${md}**` : `<b>${md}</b>`;
			out += escapeKeepText(lead, ...around(start, coreFrom)) + md + escapeKeepText(trail, ...around(coreFrom + core.length, at));
		});
		if (heading) return `${"#".repeat(Math.min(heading, 6))} ${out.trim()}`;
		return keepLine(out);
	}).join("\n");
}

// The board the "Create a Keep board" command sets up. Newest notes come first;
// a note dragged to a new place gets a keep_order between its neighbours'.
// A second view shows the archive.
const BOARD_BASE = `filters:
  and:
    - 'file.ext == "md"'
formulas:
  board_order: 'if(${ORDER_PROPERTY}, ${ORDER_PROPERTY}, number(file.ctime))'
views:
  - type: ${BOARD_VIEW}
    name: Board
    filters:
      not:
        - file.hasTag("${ARCHIVE_TAG}")
        - '${ARCHIVE_PROPERTY} == true'
    order:
      - file.name
      - note.${REMINDER_PROPERTY}
    sort:
      - property: ${PIN_PROPERTY}
        direction: DESC
      - property: formula.board_order
        direction: DESC
  - type: ${BOARD_VIEW}
    name: Archive
    filters:
      or:
        - file.hasTag("${ARCHIVE_TAG}")
        - '${ARCHIVE_PROPERTY} == true'
    order:
      - file.name
    sort:
      - property: file.mtime
        direction: DESC
`;
const INDENT_STEP = 28; // px of sideways drag per indent level
const STEP_EM = 1.5; // indent of checklist items (styles.css --list-indent), like Keep's
const MAX_STYLED_DEPTH = 5; // indent levels with alignment styles (deeper ones use level 5's)

// ----- reading checklists -----------------------------------------------------------------

// A checklist item: indentation, bullet, "[ ]" or "[x]" (any mark counts as ticked), text.
// Obsidian counts "- [ ]" followed by any space as a task (a no-break space, from a
// phone or a copied text, too): so does the plugin, or such an item was a line of the one above.
const TASK_RE = /^([ \t]*)([-*+]) \[(.)\](?:\s(.*))?$/;
// Unindented lines that end a checklist: headings, tags, rules, other lists, quotes, code, tables.
const HARD_BREAK_RE = /^(?:#|(?:---|\*\*\*|___)\s*$|[-*+](?:\s|$)|\d+[.)]\s|>|```|~~~|\|)/;
const isBlank = text => !text.trim();
const isIndented = text => /^[ \t]/.test(text);

function indentUnit(app) {
	const useTab = app.vault.getConfig("useTab") !== false;
	const tabSize = Number(app.vault.getConfig("tabSize")) || 4;
	return { useTab, tabSize, text: useTab ? "\t" : " ".repeat(tabSize) };
}

function depthOf(indent, unit) {
	const tabs = (indent.match(/\t/g) || []).length;
	const spaces = indent.length - tabs;
	return tabs + Math.ceil(spaces / unit.tabSize);
}

function parseTask(line, unit) {
	const m = TASK_RE.exec(line);
	if (!m) return null;
	return {
		indent: m[1],
		depth: depthOf(m[1], unit),
		bullet: m[2],
		mark: m[3],
		checked: m[3] !== " ",
		text: m[4] ?? "",
	};
}

// Index of the item's text in its line ("- [ ] " and the indentation before it).
function textOffset(lineText) {
	const m = TASK_RE.exec(lineText);
	return m ? m[0].length - (m[4] ?? "").length : 0;
}

// All checklists of a document. Lines under an item belong to it (its "extra"
// lines): indented text, and blank lines followed by more indented text.
// Unindented plain text right under an item belongs to it too.
function findBlocks(doc, unit) {
	const blocks = [];
	let block = null;
	const close = () => {
		if (block) blocks.push(block);
		block = null;
	};
	for (let n = 1; n <= doc.lines; n++) {
		const text = doc.line(n).text;
		const task = parseTask(text, unit);
		if (task) {
			if (!block) block = { fromLine: n, toLine: n, items: [] };
			block.items.push({ ...task, origDepth: task.depth, line: n, extra: [] });
			block.toLine = n;
			continue;
		}
		if (!block) continue;
		if (text.length && isBlank(text) && isIndented(text)) {
			// A new line inside an item (Shift+Enter), still empty: it belongs to the item.
			block.items[block.items.length - 1].extra.push(text);
			block.toLine = n;
			continue;
		}
		if (isBlank(text)) {
			let next = n + 1;
			while (next <= doc.lines && isBlank(doc.line(next).text)) next++;
			const following = next <= doc.lines ? doc.line(next).text : null;
			if (following !== null && isIndented(following) && !parseTask(following, unit)) {
				for (let k = n; k < next; k++) block.items[block.items.length - 1].extra.push(doc.line(k).text);
				n = next - 1;
				continue;
			}
			close();
			continue;
		}
		if (!isIndented(text) && HARD_BREAK_RE.test(text)) {
			close();
			continue;
		}
		block.items[block.items.length - 1].extra.push(text);
		block.toLine = n;
	}
	close();
	return blocks;
}

function findBlock(doc, lineNo, unit) {
	return findBlocks(doc, unit).find(b => b.fromLine <= lineNo && lineNo <= b.toLine) ?? null;
}

// Index just past item `index` and everything indented under it.
function descendantsEnd(items, index) {
	let end = index + 1;
	while (end < items.length && items[end].depth > items[index].depth) end++;
	return end;
}

const baseDepth = items => Math.min(...items.map(item => item.depth));

// The last line of an item with everything under it.
function lastLineOf(block, item) {
	const end = descendantsEnd(block.items, block.items.indexOf(item));
	return end < block.items.length ? block.items[end].line - 1 : block.toLine;
}

// ----- writing checklists -----------------------------------------------------------------

function renderItem(item, unit) {
	const indent = depth => (unit.useTab ? "\t".repeat(depth) : " ".repeat(unit.tabSize * depth));
	// Keep the item's own indentation characters unless its level changed.
	const lead = item.depth === item.origDepth ? item.indent : indent(item.depth);
	const head = `${lead}${item.bullet} [${item.mark}] ${item.text}`;
	if (item.depth === item.origDepth) return [head, ...item.extra].join("\n");
	// Extra lines follow the item in or out by the same number of levels.
	const oldIndent = indent(item.origDepth + 1);
	const newIndent = indent(item.depth + 1);
	const extra = item.extra.map(line => (line.startsWith(oldIndent) ? newIndent + line.slice(oldIndent.length) : line));
	return [head, ...extra].join("\n");
}

// Unticking a sub-item unticks the items it's under, like Keep: nothing unticked stays
// under a ticked item. Returns the topmost item unticked (or `index`).
function untickParents(items, index) {
	let top = index;
	let depth = items[index].depth;
	for (let i = index - 1; i >= 0; i--) {
		if (items[i].depth >= depth) continue;
		depth = items[i].depth;
		if (!items[i].checked) continue;
		items[i].checked = false;
		items[i].mark = " ";
		top = i;
	}
	return top;
}

// Where ticked items show, like Keep: ticking never moves an item - the note keeps every
// item in its place, so unticking puts it back exactly there, whatever was ticked or
// unticked in between. The editor hides a ticked item in its place and shows it in the
// "ticked items" section below the list instead, with everything under it, below faded
// copies of its unticked parents ("ghosts"). Returns the section's groups (one per
// top-level item, rows in note order) and the indexes of the items hidden in the list.
function tickedLayout(items, settings) {
	const groups = [];
	const hidden = new Set();
	if (!items.length || !settings.sinkTicked) return { groups, hidden };
	const base = baseDepth(items);
	const row = (item, ghost) => ({
		ghost, level: item.depth, line: item.line, text: item.text, checked: item.checked,
		extra: item.extra.map(line => line.trim()),
	});
	let rows = [];
	let parents = [];
	for (let i = 0; i < items.length;) {
		const item = items[i];
		if (item.depth <= base) {
			if (rows.length) groups.push(rows);
			rows = [];
			parents = [];
		}
		while (parents.length && items[parents[parents.length - 1].index].depth >= item.depth) parents.pop();
		// A ticked sub-item stays in its place if ghost parents are turned off.
		if (!item.checked || (parents.length && !settings.ghostParents)) {
			parents.push({ index: i, shown: false });
			i++;
			continue;
		}
		for (const parent of parents) {
			if (parent.shown) continue;
			parent.shown = true;
			rows.push(row(items[parent.index], true));
		}
		const end = descendantsEnd(items, i);
		for (let k = i; k < end; k++) {
			hidden.add(k);
			rows.push(row(items[k], false));
		}
		i = end;
	}
	if (rows.length) groups.push(rows);
	return { groups, hidden };
}

// The line numbers of a checklist that the editor hides (ticked items, in the section).
function hiddenLines(block, settings) {
	const lines = new Set();
	const { items } = block;
	for (const i of tickedLayout(items, settings).hidden) {
		const last = i + 1 < items.length ? items[i + 1].line - 1 : block.toLine;
		for (let n = items[i].line; n <= last; n++) lines.add(n);
	}
	return lines;
}

// Deleting what's selected (typing over it, Enter, a paste, Cut) takes away what's seen:
// ticked items in between, out of sight in the ticked section, stay. What deleting
// `from`-`to` comes to then (null: it touches none): where it starts and ends as seen -
// never inside them (out of sight, a selection can only start or end at their edge) - and
// the items it would take along, to be kept ({ item, from, to }, in note order).
function keptTicked(doc, from, to, unit, settings) {
	if (!settings.sinkTicked || from >= to) return null;
	const hidden = [];
	for (const block of findBlocks(doc, unit)) {
		const set = tickedLayout(block.items, settings).hidden;
		block.items.forEach((item, i) => {
			if (!set.has(i)) return;
			const last = i + 1 < block.items.length ? block.items[i + 1].line - 1 : block.toLine;
			const range = { item, from: doc.line(item.line).from, to: doc.line(last).to };
			const prev = hidden[hidden.length - 1];
			range.run = prev && prev.to + 1 === range.from ? prev.run : { from: range.from };
			range.run.to = range.to;
			hidden.push(range);
		});
	}
	if (!hidden.some(h => from <= h.to && to >= h.from)) return null;
	const runAt = pos => hidden.find(h => h.run.from <= pos && pos <= h.run.to)?.run;
	const start = runAt(from);
	const end = runAt(to);
	if (start) from = Math.min(start.to + 1, doc.length);
	if (end) to = Math.max(end.from - 1, 0);
	return { from, to, kept: hidden.filter(h => from < h.from && h.to < to) };
}

// Where ticked items kept that way go: after the list item the deleting ended in, with
// everything under it, at their levels (no deeper than one under the item above, nor
// taking the items below in under them). The change to make, in `doc` (where the deleting
// is done, `pos`: where it ended).
function placeTicked(doc, pos, kept, unit) {
	const line = doc.lineAt(pos);
	const blocks = findBlocks(doc, unit);
	const block = blocks.find(b => b.fromLine <= line.number && line.number <= b.toLine);
	let after = line;
	let above = null;
	let below = null;
	if (block) {
		const { items } = block;
		let top = items.length - 1;
		while (top > 0 && items[top].line > line.number) top--;
		for (let k = top - 1; k >= 0; k--) if (items[k].depth < items[top].depth) top = k;
		after = doc.line(lastLineOf(block, items[top]));
		above = [...items].reverse().find(item => item.line <= after.number);
		below = items.find(item => item.line > after.number) ?? null;
	} else {
		below = blocks.find(b => b.fromLine === line.number + 1)?.items[0] ?? null;
	}
	const lowest = below ? below.depth : 0;
	const placed = [];
	const lines = kept.map(({ item }) => {
		const parent = [...placed].reverse().find(p => p.was < item.depth);
		const prev = placed[placed.length - 1];
		const deepest = prev ? prev.now + 1 : above ? above.depth + 1 : lowest;
		const now = parent ? parent.now + 1 : Math.max(lowest, Math.min(item.depth, deepest));
		placed.push({ was: item.depth, now });
		return renderItem({ ...item, depth: now, origDepth: item.depth }, unit);
	});
	// Text right under them would be theirs (out of sight with them): a blank line between.
	const next = !block && !below && after.number < doc.lines ? doc.line(after.number + 1).text : null;
	const apart = next !== null && !isBlank(next) && (isIndented(next) || !HARD_BREAK_RE.test(next)) ? "\n" : "";
	return { from: after.to, insert: `\n${lines.join("\n")}${apart}` };
}

// The changes that delete every ticked item of a note's text (with its further lines), like
// Keep's "Delete ticked items", and how many items that is. Nothing unticked goes: an unticked
// sub-item of a ticked item stays, one level further out for each item it loses above it - and
// under no other item than those it was under.
function tickedDeletion(text, unit) {
	const lines = text.split("\n");
	const starts = [];
	let at = 0;
	for (const line of lines) {
		starts.push(at);
		at += line.length + 1;
	}
	// What looks like an item inside a code block is code: part of what it stands in.
	const code = new Set();
	let fence = null;
	lines.forEach((line, i) => {
		const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			code.add(i + 1);
			if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length)) fence = null;
		} else if (mark) fence = mark;
	});
	const doc = { lines: lines.length, line: n => ({ text: lines[n - 1] }) };
	const changes = [];
	let count = 0;
	for (const block of findBlocks(doc, unit)) {
		const above = []; // the items the one at hand is under: { depth, ticked, now: its new depth }
		const gone = []; // runs of lines to delete
		let last = false; // was the item before deleted?
		block.items.forEach((item, i) => {
			const end = i + 1 < block.items.length ? block.items[i + 1].line - 1 : block.toLine;
			const isCode = code.has(item.line);
			if (!isCode) while (above.length && above[above.length - 1].depth >= item.depth) above.pop();
			const ticked = isCode ? last : item.checked;
			let now = item.depth;
			if (ticked) {
				if (!isCode) count++;
				const run = gone[gone.length - 1];
				if (run && run[1] === item.line - 1) run[1] = end;
				else gone.push([item.line, end]);
			} else if (!isCode) {
				const out = above.filter(a => a.ticked).length;
				if (out) {
					const parent = above.filter(a => !a.ticked).pop();
					now = Math.min(item.depth - out, parent ? parent.now + 1 : above[0].depth);
					const from = starts[item.line - 1];
					const to = starts[end - 1] + lines[end - 1].length;
					changes.push({ from, to, insert: renderItem({ ...item, depth: now }, unit) });
				}
			}
			if (!isCode) above.push({ depth: item.depth, ticked, now });
			last = ticked;
		});
		for (const [first, end] of gone) {
			const before = first > 1 ? lines[first - 2] : "";
			const after = end < lines.length ? lines[end] : "";
			const whole = first === block.fromLine && end === block.toLine;
			let from = starts[first - 1];
			let to = starts[end - 1] + lines[end - 1].length;
			// The lines go with one line break - but text above and below a list that's gone
			// altogether stays apart ("---" right under a text would make it a heading).
			if (!(whole && before.trim() && after.trim())) {
				if (end < lines.length) to++;
				else if (first > 1) from--;
			}
			changes.push({ from, to, insert: "" });
		}
	}
	changes.sort((a, b) => a.from - b.from || a.to - b.to);
	return { changes, count };
}

// Two copies of one note, each changed on its own (a note renamed on one device while another
// still had changes of it that hadn't synced: Obsidian Sync keeps those under the former name).
// One text with everything of both - nothing of either is lost: `ours` gives the properties and
// the order; a line only in `theirs` comes in where it was there (after the line it followed
// in both); a line in both, ticked in one of them, is ticked.
function mergeCopies(ours, theirs) {
	const split = text => {
		const m = /^---\n[\s\S]*?\n---\n/.exec(text);
		return m ? [m[0], text.slice(m[0].length)] : ["", text];
	};
	const [front, a] = split(ours);
	const A = a.split("\n");
	const B = split(theirs)[1].split("\n");
	const TICK = /^(\s*[-*+] \[)[^\]](\])/;
	const key = line => line.replace(TICK, "$1 $2").replace(/\u2019/g, "'").trimEnd();
	const isTicked = line => /^\s*[-*+] \[[xX]\]/.test(line);
	const both = (x, y) => (isTicked(y) && !isTicked(x) ? x.replace(TICK, "$1x$2") : x);
	let s = 0;
	while (s < A.length && s < B.length && key(A[s]) === key(B[s])) s++;
	let e = 0;
	while (e < A.length - s && e < B.length - s && key(A[A.length - 1 - e]) === key(B[B.length - 1 - e])) e++;
	const a1 = A.slice(s, A.length - e);
	const b1 = B.slice(s, B.length - e);
	// The longest run of lines both have in the same order (the rest: each copy's own).
	const pairs = [];
	const n = a1.length;
	const m = b1.length;
	if (n * m <= 4e6) {
		const L = new Int32Array((n + 1) * (m + 1));
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				L[i * (m + 1) + j] = key(a1[i]) === key(b1[j]) ? L[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(L[(i + 1) * (m + 1) + j], L[i * (m + 1) + j + 1]);
			}
		}
		for (let i = 0, j = 0; i < n && j < m;) {
			if (key(a1[i]) === key(b1[j])) {
				pairs.push([i, j]);
				i++;
				j++;
			} else if (L[(i + 1) * (m + 1) + j] >= L[i * (m + 1) + j + 1]) i++;
			else j++;
		}
	}
	const inOurs = new Set(A.map(key)); // (a line moved elsewhere in ours isn't brought in twice)
	const out = [];
	for (let k = 0; k < s; k++) out.push(both(A[k], B[k]));
	let i = 0;
	let j = 0;
	for (const [pi, pj] of [...pairs, [n, m]]) {
		while (i < pi) out.push(a1[i++]);
		while (j < pj) {
			const line = b1[j++];
			if (!inOurs.has(key(line))) out.push(line);
		}
		if (pi < n) {
			out.push(both(a1[pi], b1[pj]));
			i = pi + 1;
			j = pj + 1;
		}
	}
	for (let k = 0; k < e; k++) out.push(both(A[A.length - e + k], B[B.length - e + k]));
	return front + out.join("\n");
}

// The change that makes `text` out of `old` (from the first difference to the last).
function changeBetween(old, text) {
	let from = 0;
	while (from < old.length && from < text.length && old[from] === text[from]) from++;
	let end = 0;
	while (end < old.length - from && end < text.length - from && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
	if (from === old.length && from === text.length) return ChangeSet.of([], old.length);
	return ChangeSet.of({ from, to: old.length - end, insert: text.slice(from, text.length - end) }, old.length);
}

// A short fingerprint of a note's text: whether it has changed since.
function textSum(text) {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
	return `${(h >>> 0).toString(36)}.${text.length}`;
}

// `theirs` with the Keep title `ours` has (the rest of its properties its own).
function withTitleOf(ours, theirs) {
	const props = text => {
		const info = obsidian.getFrontMatterInfo(text);
		return [info, (info.exists ? obsidian.parseYaml(info.frontmatter) : null) ?? {}];
	};
	const mine = props(ours)[1];
	const [info, other] = props(theirs);
	if (mine[TITLE_PROPERTY] === other[TITLE_PROPERTY]) return theirs;
	if (mine[TITLE_PROPERTY] === undefined) delete other[TITLE_PROPERTY];
	else other[TITLE_PROPERTY] = mine[TITLE_PROPERTY];
	const yaml = Object.keys(other).length ? obsidian.stringifyYaml(other) : "";
	return (yaml ? `---\n${yaml}---\n` : "") + (info.exists ? theirs.slice(info.contentStart) : theirs);
}

// Whether `theirs` is a copy of the note `ours` (most of its lines are there), not a new note
// that happens to have its former name.
function sameNoteCopies(ours, theirs) {
	const lines = text => text.split("\n").map(line => line.replace(/^(\s*[-*+] \[)[^\]](\])/, "$1 $2").trim()).filter(line => line.length > 3 && line !== "---");
	const have = new Set(lines(ours));
	const theirLines = lines(theirs);
	return theirLines.length >= 3 && theirLines.filter(line => have.has(line)).length / theirLines.length >= 0.5;
}

const ownEdit = Annotation.define(); // our own edits must not trigger sorting again
const clickEdit = Annotation.define(); // a checkbox or × clicked: not done to what's selected
const ownSelect = Annotation.define(); // our own selections (Ctrl/Cmd+A) are left as they are
const refreshEffect = StateEffect.define();

// `from`: where lines were seen last (line number -> their rectangle), for those not at their
// place in the note (an item being dragged).
function writeItems(view, block, items, unit, from = null) {
	const change = listChange(view.state.doc, block, items, unit, view.state.selection);
	if (!change) return false;
	// Which line each line of the list is now.
	const now = new Map();
	let n = block.fromLine;
	for (const item of items) for (let k = 0; k <= item.extra.length; k++) now.set(item.line + k, n++);
	glide(view, { ...change, annotations: ownEdit.of(true) }, { lineNow: line => now.get(line) ?? line, from });
	return true;
}

// ----- movement: like Keep, what a change moves glides to its new place ---------------------

const GLIDE = { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" };
const gliding = new WeakMap(); // an element -> its movement
const glides = new Set(); // the movements going on
const wantsCalm = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Move an element that is at its new place already from where it was (`from`, a rectangle).
function glideFrom(el, from, to = el.getBoundingClientRect()) {
	const x = from.left - to.left;
	const y = from.top - to.top;
	if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return;
	const move = el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], GLIDE);
	gliding.set(el, move);
	glides.add(move);
	move.onfinish = move.oncancel = () => glides.delete(move);
}

// Everything in a note at its place now: what goes by where lines are on screen (a key moving
// the cursor, a click in the text, a drag) would go wrong with them still on their way.
function endGlides(view) {
	for (const move of [...glides]) if (view.dom.contains(move.effect?.target)) move.cancel();
}

// What a note's editor shows on screen: a key for each line, ticked item, divider... -> the
// element and its rectangle. The keys tell a line of the list from a row in the ticked section.
function shownParts(view) {
	const parts = new Map();
	const box = view.scrollDOM.getBoundingClientRect();
	const top = Math.max(box.top, 0);
	const bottom = Math.min(box.bottom, window.innerHeight);
	const add = (key, el) => {
		const rect = el.getBoundingClientRect();
		if (rect.height && rect.bottom > top && rect.top < bottom) parts.set(key, { el, rect });
	};
	let labels = 0;
	for (const el of view.contentDOM.children) {
		if (el.hasClass("cm-gap")) continue;
		const rect = el.getBoundingClientRect();
		if (rect.bottom <= top || rect.top >= bottom) continue;
		const section = el.hasClass("fkm-ticked-section") ? el : el.querySelector(".fkm-ticked-section");
		if (section) {
			add(`label-${labels++}`, section.querySelector(".fkm-ticked-label"));
			for (const row of section.querySelectorAll(".fkm-ghost-item")) add(`${row.fkmRow.ghost ? "ghost" : "row"} ${row.fkmRow.line}`, row);
		} else add(`${el.hasClass("cm-line") ? "line" : "other"} ${view.state.doc.lineAt(view.posAtDOM(el)).number}`, el);
	}
	const footer = view.scrollDOM.querySelector(".fkm-note-footer");
	if (footer) add("footer", footer);
	return parts;
}

// A copy of lines of a note, to be shown over it (not in the text: only a picture of them).
function pictureOf(view, parts) {
	const first = parts[0];
	const style = getComputedStyle(first.el);
	const layer = createDiv({ cls: "fkm-lines-picture", attr: { "aria-hidden": "true" } });
	for (const name of ["font-family", "font-size", "font-weight", "color"]) layer.style.setProperty(name, style.getPropertyValue(name));
	for (const { el, copy = el.cloneNode(true) } of parts) {
		copy.querySelectorAll("[contenteditable]").forEach(part => part.removeAttribute("contenteditable"));
		copy.style.width = "100%";
		if (copy.hasClass("fkm-ghost-item")) layer.addClass("fkm-rows-picture");
		layer.appendChild(copy);
	}
	const left = Math.min(...parts.map(part => part.rect.left));
	layer.style.width = `${first.rect.width}px`;
	view.dom.appendChild(layer);
	const at = layer.getBoundingClientRect();
	layer.style.left = `${left - at.left}px`;
	layer.style.top = `${first.rect.top - at.top}px`;
	return layer;
}

// Make a change in a note, with everything on screen gliding from where it was to where it is
// then; what goes (ticked: into the ticked section) fades out where it was.
//  `lineNow`: a line's number after the change (null: gone); left out: from the change itself
//  `from`: see writeItems
//  `ticks`: it ticks or unticks items (they're seen ticked, or not, before they go)
//  `keepPlace`: the note stays scrolled where it is
function glide(view, spec, { lineNow = null, from = null, ticks = false, keepPlace = true } = {}) {
	const restoreScroll = keepPlace ? keepScroll(view) : () => {};
	let before = null;
	try {
		if (!wantsCalm() && typeof view.contentDOM.animate === "function" && view.contentDOM.offsetHeight) {
			before = shownParts(view);
			for (const [key, part] of before) {
				gliding.get(part.el)?.cancel(); // (still on its way from the change before: on from there)
				if (/^(line|row) /.test(key)) part.copy = part.el.cloneNode(true);
			}
		}
	} catch (err) {
		console.error("[Full Keep Mode] No movement:", err);
		before = null;
	}
	const doc = view.state.doc;
	const tr = view.state.update(spec);
	view.dispatch(tr);
	restoreScroll();
	if (!before) return;
	try {
		const cuts = [];
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			if (!inserted.length) cuts.push([fromA, toA]);
		}, true);
		const where = lineNow ?? (n => {
			const line = doc.line(n);
			if (cuts.some(([start, end]) => start <= line.from && end >= line.to && end > line.from)) return null;
			return tr.newDoc.lineAt(tr.changes.mapPos(line.from, 1)).number;
		});
		const old = new Map();
		const left = [];
		for (const [key, part] of before) {
			const [kind, n] = key.split(" ");
			const line = n === undefined ? undefined : Number(n);
			const now = line === undefined ? undefined : where(line);
			const rect = kind === "line" && from?.get(line) || part.rect;
			if (now === null) left.push(part);
			else old.set(now === undefined ? kind : `${kind} ${now}`, { ...part, rect });
		}
		// Dragged from out of sight.
		for (const [n, rect] of from ?? []) if (!before.has(`line ${n}`)) old.set(`line ${where(n)}`, { rect });
		const after = shownParts(view);
		for (const [key, { el, rect }] of after) {
			const was = old.get(key);
			if (was) glideFrom(el, was.rect, rect);
			else {
				// New here: from the list to the ticked section or back - or only into sight now.
				const [kind, n] = key.split(" ");
				const elsewhere = kind === "row" ? old.has(`line ${n}`) : kind === "line" && old.has(`row ${n}`);
				if (elsewhere || kind === "ghost" || /^label/.test(kind)) el.animate([{ opacity: 0 }, { opacity: 1 }], GLIDE);
			}
		}
		// Gone from its place (not only out of sight now, scrolled).
		for (const [key, part] of old) {
			const [kind, n] = key.split(" ");
			if (part.copy && !after.has(key) && !(kind === "row" ? hasRow(view, Number(n)) : lineOf(view, Number(n)))) left.push(part);
		}
		for (const part of left.slice(0, 12)) if (part.copy) {
			const box = part.copy.querySelector(".task-list-item-checkbox");
			if (ticks && box) {
				box.checked = !box.checked;
				part.copy.toggleClass("fkm-ticked-now", box.checked);
			}
			const picture = pictureOf(view, [part]);
			const fade = picture.animate([{ opacity: 1 }, { opacity: 0 }], { duration: GLIDE.duration, easing: "ease-in" });
			const done = () => picture.remove();
			fade.onfinish = done;
			window.setTimeout(done, GLIDE.duration + 200);
		}
	} catch (err) {
		console.error("[Full Keep Mode] No movement:", err);
	}
}

// A line's element in the list (null: it's not there), and whether it's in the ticked section.
function lineOf(view, n) {
	const { node } = view.domAtPos(view.state.doc.line(n).from);
	const el = (node.nodeType === 3 ? node.parentElement : node)?.closest?.(".cm-line");
	return el && view.state.doc.lineAt(view.posAtDOM(el)).number === n ? el : null;
}
const hasRow = (view, n) => [...view.contentDOM.querySelectorAll(".fkm-ticked-section")]
	.some(dom => dom.fkmSection.groups.some(rows => rows.some(row => !row.ghost && row.line === n)));

// The change that makes a checklist of `items` out of the one at `block` (null: none), and
// where the cursor is then.
function listChange(doc, block, items, unit, selection) {
	const from = doc.line(block.fromLine).from;
	const to = doc.line(block.toLine).to;
	const rendered = items.map(item => renderItem(item, unit));
	const insert = rendered.join("\n");
	const old = doc.sliceString(from, to);
	if (insert === old) return null;
	// Change only the part that differs, so the lines around it stay as they are.
	let start = 0;
	while (start < old.length && start < insert.length && old[start] === insert[start]) start++;
	let end = 0;
	while (end < old.length - start && end < insert.length - start
		&& old[old.length - 1 - end] === insert[insert.length - 1 - end]) end++;
	// Whole lines: for 0.7 s after a tap, Obsidian's phone app only shifts what it draws in
	// place of "[ ]", links... along with a change. A line break that came into the middle
	// of one broke the whole editor down.
	start = insert.lastIndexOf("\n", start - 1) + 1;
	const lineBreak = old.slice(old.length - end).indexOf("\n");
	end = lineBreak < 0 ? 0 : end - lineBreak;
	const changes = { from: from + start, to: to - end, insert: insert.slice(start, insert.length - end) };
	// The cursor (and a selection) stays in the item it was in, at the same place in its
	// text, also when the item moves (ticked, dragged, indented) - mapped through the
	// change, it could land anywhere in the moved lines, even inside a "- [ ]".
	const mapped = ChangeSet.of(changes, doc.length);
	const place = pos => {
		if (pos < from || pos > to) return mapped.mapPos(pos);
		const line = doc.lineAt(pos);
		const index = items.findIndex(item => item.line <= line.number && line.number <= item.line + (item.extra?.length ?? 0));
		if (index < 0) return mapped.mapPos(pos);
		const row = line.number - items[index].line;
		const lead = text => (row === 0 ? textOffset(text) : text.match(/^[ \t]*/)[0].length);
		const column = Math.max(0, pos - line.from - lead(line.text));
		const lines = rendered[index].split("\n");
		const r = Math.min(row, lines.length - 1);
		let at = from;
		for (let i = 0; i < index; i++) at += rendered[i].length + 1;
		for (let i = 0; i < r; i++) at += lines[i].length + 1;
		return at + Math.min((r === row ? lead(lines[r]) : lines[r].length) + column, lines[r].length);
	};
	return {
		changes,
		selection: EditorSelection.create(selection.ranges.map(r => EditorSelection.range(place(r.anchor), place(r.head))), selection.mainIndex),
	};
}

// Remember where the note (and anything around it that scrolls, like the Keep
// pop-up) is scrolled to; the returned function scrolls everything back there,
// now and once the browser has drawn the change. Phones otherwise jump to the top.
function keepScroll(view) {
	const saved = [];
	for (let el = view.scrollDOM; el; el = el.parentElement) {
		if (el.scrollHeight > el.clientHeight) saved.push([el, el.scrollTop]);
	}
	const restore = () => saved.forEach(([el, top]) => {
		if (el.scrollTop !== top) el.scrollTop = top;
	});
	return () => {
		restore();
		requestAnimationFrame(() => {
			restore();
			requestAnimationFrame(restore);
		});
	};
}

// The element that scrolls `el` (the note in a tab or pop-up, or the board).
function scrollParent(el) {
	for (; el; el = el.parentElement) {
		const overflow = getComputedStyle(el).overflowY;
		if ((overflow === "auto" || overflow === "scroll") && el.scrollHeight > el.clientHeight) return el;
	}
	return null;
}

// While dragging, like Keep: near the top or bottom edge of the scrolling area it
// scrolls, faster the closer to the edge, also while the pointer rests there.
// `onScroll` runs after each step (to update the drop place).
function edgeAutoScroll(scroller, onScroll) {
	const EDGE = 60;
	const MAX_STEP = 18;
	let y = null;
	let frame = 0;
	const tick = () => {
		frame = 0;
		if (y === null || !scroller) return;
		const box = scroller.getBoundingClientRect();
		const top = Math.max(box.top, 0);
		const bottom = Math.min(box.bottom, window.innerHeight);
		let step = 0;
		if (y < top + EDGE) step = -Math.min(MAX_STEP, Math.ceil(((top + EDGE - y) / EDGE) * MAX_STEP));
		else if (y > bottom - EDGE) step = Math.min(MAX_STEP, Math.ceil(((y - bottom + EDGE) / EDGE) * MAX_STEP));
		if (!step) return;
		const before = scroller.scrollTop;
		scroller.scrollTop += step;
		if (scroller.scrollTop === before) return; // at the top or bottom
		onScroll?.();
		frame = requestAnimationFrame(tick);
	};
	return {
		update(py) {
			y = py;
			if (!frame) frame = requestAnimationFrame(tick);
		},
		stop() {
			y = null;
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
		},
	};
}

// Where the note's text starts: after the properties (front matter), if any.
function bodyStart(doc) {
	if (doc.lines < 2 || doc.line(1).text !== "---") return 0;
	for (let n = 2; n <= doc.lines; n++) {
		if (/^(---|\.\.\.)\s*$/.test(doc.line(n).text)) return n < doc.lines ? doc.line(n + 1).from : doc.length;
	}
	return 0;
}

// ----- the editor extension -----------------------------------------------------------------

function checklistExtension(plugin) {
	const app = plugin.app;
	const settings = () => plugin.settings;

	const fileOf = state => (obsidian.editorInfoField ? state.field(obsidian.editorInfoField, false)?.file : null);
	const enabledFor = state => {
		const file = fileOf(state);
		if (!file) return true;
		return app.metadataCache.getFileCache(file)?.frontmatter?.[OPT_OUT_PROPERTY] !== false;
	};

	// Tick or untick an item shown in the ticked section; unticked, it shows in its place again.
	const toggle = (view, row) => {
		const doc = view.state.doc;
		if (row.line > doc.lines) return;
		const line = doc.line(row.line);
		const m = TASK_RE.exec(line.text);
		if (!m || (m[3] !== " ") !== row.checked || (m[4] ?? "") !== row.text) return;
		const pos = line.from + m[1].length + 3;
		glide(view, { changes: { from: pos, to: pos + 1, insert: row.checked ? " " : "x" }, userEvent: "input", annotations: clickEdit.of(true) }, { ticks: true, keepPlace: false });
	};

	// The item on a line, in its checklist.
	const itemOnLine = (doc, lineNo) => {
		if (lineNo > doc.lines) return null;
		const block = findBlock(doc, lineNo, indentUnit(app));
		const index = block ? block.items.findIndex(i => i.line === lineNo) : -1;
		return index < 0 ? null : { block, index, item: block.items[index] };
	};

	// A ticked item's text edited in the ticked section: written into the note (its lines
	// after the first are its extra lines, like Shift+Enter makes them).
	const tickedEdit = Annotation.define();
	const editTicked = (view, row, text) => {
		const found = itemOnLine(view.state.doc, row.line);
		if (!found || found.item.text !== row.text) return false;
		const { item } = found;
		const doc = view.state.doc;
		const head = doc.line(item.line);
		const from = head.from + textOffset(head.text);
		const to = doc.line(item.line + item.extra.length).to;
		const unit = indentUnit(app);
		const inner = unit.useTab ? "\t".repeat(item.depth + 1) : " ".repeat(unit.tabSize * (item.depth + 1));
		const [first, ...more] = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n");
		const insert = [first, ...more.map(line => inner + line)].join("\n");
		if (doc.sliceString(from, to) === insert) return true;
		view.dispatch({ changes: { from, to, insert }, userEvent: "input.type", annotations: tickedEdit.of(true) });
		return true;
	};

	// Delete an item with its sub-items (Keep's x). `moveCursor`: to the end of the item above.
	const deleteItemLine = (view, lineNo, moveCursor) => {
		const doc = view.state.doc;
		const found = itemOnLine(doc, lineNo);
		if (!found) return;
		const { block, index } = found;
		const items = block.items;
		const end = descendantsEnd(items, index);
		const lastLine = end < items.length ? items[end].line - 1 : block.toLine;
		const first = doc.line(items[index].line);
		const last = doc.line(lastLine);
		// The lines go, with one line break.
		const from = first.from > 0 ? first.from - 1 : first.from;
		const to = first.from > 0 ? last.to : Math.min(last.to + 1, doc.length);
		glide(view, { changes: { from, to }, selection: moveCursor ? { anchor: from } : undefined, userEvent: "delete", scrollIntoView: false, annotations: clickEdit.of(true) });
	};

	const makeGrip = view => {
		// No aria-label: Obsidian would show it as a tooltip right over the list while dragging.
		// (Its dots, like the x, are drawn by styles.css: an icon's own elements, in each line,
		// made a long note slow to scroll - on phones its text came in late.)
		const el = createSpan({ cls: "fkm-grip" });
		el.addEventListener("pointerdown", event => plugin.startItemDrag(view, el, event));
		// Phones: no tap-to-focus, no click and no scrolling from touching the grip
		// (focusing the editor made iOS jump to the cursor, often at the top).
		// Nor does a sideways drag open Obsidian's sidebar (swipe from the left).
		const stop = event => {
			if (event.cancelable) event.preventDefault();
			event.stopPropagation();
		};
		el.addEventListener("touchstart", stop, { passive: false });
		el.addEventListener("touchmove", stop, { passive: false });
		el.addEventListener("touchend", stop, { passive: false });
		el.addEventListener("mousedown", stop);
		el.addEventListener("click", stop);
		return el;
	};

	// Ticking from a checkbox anywhere in a line: the mark inside its "- [ ]".
	const tickAt = (view, el) => {
		const line = view.state.doc.lineAt(view.posAtDOM(el));
		const m = TASK_RE.exec(line.text);
		if (!m) return;
		const pos = line.from + m[1].length + 3;
		glide(view, { changes: { from: pos, to: pos + 1, insert: m[3] === " " ? "x" : " " }, userEvent: "input" }, { ticks: true });
	};

	// Everything in front of an item's text - its indentation, grip, checkbox and the
	// space after it - as one piece that isn't text, like in Keep: the cursor and a
	// selection can't go into it (also not on phones, whose own selection handles
	// don't know the plugin's rules), and nothing in it can be selected.
	class PrefixWidget extends WidgetType {
		constructor(mark, levels, grip) {
			super();
			this.mark = mark;
			this.levels = levels;
			this.grip = grip;
		}
		eq(other) {
			return other.mark === this.mark && other.levels === this.levels && other.grip === this.grip;
		}
		toDOM(view) {
			const el = createSpan({ cls: "fkm-prefix" });
			el.createSpan({ cls: "fkm-step-probe" }); // one indent step, for measuring
			for (let k = 0; k < this.levels; k++) el.createSpan({ cls: "fkm-indent-step" });
			if (this.grip) el.appendChild(makeGrip(view));
			// A span, not a <label>: a tap anywhere on a label (also the gap to the text)
			// would tick the checkbox.
			const label = el.createSpan({ cls: "task-list-label fkm-checkbox" });
			const box = label.createEl("input", { cls: "task-list-item-checkbox", type: "checkbox" });
			box.dataset.task = this.mark;
			box.checked = this.mark !== " ";
			// Don't move the cursor or focus the editor (no keyboard popping up on phones).
			label.addEventListener("mousedown", event => event.preventDefault());
			box.addEventListener("click", event => {
				event.preventDefault();
				tickAt(view, el);
			});
			// Keep's x, at the right of the line (placed by styles.css).
			const x = el.createSpan({ cls: "fkm-delete clickable-icon", attr: { "aria-label": "Delete" } });
			x.addEventListener("mousedown", event => {
				event.preventDefault(); // neither the cursor nor the keyboard moves
				event.stopPropagation();
			});
			x.addEventListener("click", event => {
				event.preventDefault();
				event.stopPropagation();
				deleteItemAt(view, el);
			});
			x.addEventListener("touchstart", event => {
				if (event.cancelable) event.preventDefault();
				event.stopPropagation();
			}, { passive: false });
			x.addEventListener("touchend", event => {
				if (event.cancelable) event.preventDefault();
				event.stopPropagation();
				deleteItemAt(view, el);
			}, { passive: false });
			// Tappable itself, so a phone keeps a tap next to the checkbox where it is,
			// instead of moving it onto the checkbox (phones move taps onto the nearest
			// tappable thing). The tap puts the cursor at the item's text (tapToItem).
			el.addEventListener("click", event => {
				if (!event.target.closest("input, .fkm-grip, .fkm-delete")) event.preventDefault();
			});
			return el;
		}
		ignoreEvent() {
			return true;
		}
	}

	// Keep's ×, right of the item being edited (and of the one under the mouse): deletes
	// the item with its sub-items, like Keep. Not text either.
	// The cursor goes to the end of the item above.
	const deleteItemAt = (view, el) => deleteItemLine(view, view.state.doc.lineAt(view.posAtDOM(el)).number, true);
	// Source mode: the raw "- [ ]" stays text, with a grip in front of it.
	class GripWidget extends WidgetType {
		eq() {
			return true;
		}
		toDOM(view) {
			return makeGrip(view);
		}
		ignoreEvent() {
			return true;
		}
	}

	// Stands in for the leading whitespace of an item's extra line (Shift+Enter): its
	// width puts the text under the item's text, and the cursor can't go into it.
	class SpacerWidget extends WidgetType {
		constructor(depth) {
			super();
			this.depth = depth;
		}
		eq(other) {
			return other.depth === this.depth;
		}
		toDOM() {
			return createSpan({ cls: `fkm-extra-spacer fkm-depth-${this.depth}` });
		}
		ignoreEvent() {
			return true;
		}
	}

	// The "N ticked items" divider and the ticked items, like Keep's: each can be unticked,
	// edited (its text, a tap or click on it) and deleted (the x); faded copies of the
	// unticked items they're under ("ghosts") show where they belong.
	// (`view`: the editor, for the note the links are in: they show their notes' titles, see linkTitle)
	const shownText = (md, view) => md
		.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
		.replace(/\[\[([^\]]*)\]\]/g, (m, name) => plugin.linkTitle(name, view?.state.field(obsidian.editorInfoField, false)?.file?.path ?? "") ?? name)
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/<\/?(?:b|i|u|s|strong|em|mark)>/g, "")
		.replace(/(^|[^\\])(\*\*\*|\*\*|__|~~|==)/g, "$1")
		.replace(/\\([!-/:-@[-`{-~])/g, "$1");
	const rawText = row => [row.text, ...row.extra].join("\n");
	const displayText = (row, view) => [row.text, ...row.extra].map(md => shownText(md, view)).join("\n");
	// A long section draws only the groups near the screen and keeps the others' room free:
	// hundreds of rows drawn at once, whenever the section came into sight, held up a phone for
	// a second or more - scrolling there, the note's text was gone that long.
	const MANY_ROWS = 60; // up to so many, all are drawn
	const AROUND = 1000; // px drawn above and below the screen
	const groupHeights = new WeakMap(); // editor -> { width, font, of: what a group looks like -> its height }
	class TickedSection extends WidgetType {
		constructor(count, groups) {
			super();
			this.count = count;
			this.groups = groups;
			this.long = groups.reduce((sum, rows) => sum + rows.length, 0) > MANY_ROWS;
			this.key = JSON.stringify([count, groups, plugin.titlesVersion]); // (a linked note's title shown in a row may have changed)
			// The rows without their text: while a ticked item's text is being edited, the
			// section stays as it is as long as this is the same.
			this.shape = JSON.stringify(groups.map(rows => rows.map(r => [r.ghost, r.level, r.checked])));
		}
		eq(other) {
			return other.key === this.key;
		}
		toDOM(view) {
			const el = createDiv({ cls: "fkm-ticked-section" });
			el.fkmShape = this.shape;
			el.createDiv({ cls: "fkm-ticked-label", text: this.label() });
			el.fkmFrom = 0;
			// (Where it is on screen isn't known yet: from the top, for now - see follow.)
			let to = this.groups.length;
			if (this.long) for (let rows = to = 0; rows < MANY_ROWS / 2; to++) rows += this.groups[to].length;
			this.show(el, view, 0, to);
			// Clicks on the section don't move the editor's cursor (but the text of a ticked
			// item can be clicked into).
			el.addEventListener("mousedown", event => {
				if (!event.target.closest(".fkm-ticked-text")) event.preventDefault();
			});
			return el;
		}
		drawGroup(rows, view) {
			const group = createDiv({ cls: "fkm-ghost-group" });
			group.fkmKey = this.groupKey(rows);
			for (const row of rows) this.drawRow(group, row, view);
			return group;
		}
		// What a group looks like (not which lines of the note it shows).
		groupKey(rows) {
			return JSON.stringify([rows.map(({ line, ...row }) => row), plugin.titlesVersion]);
		}
		get keys() {
			return this.groupKeys ??= this.groups.map(rows => this.groupKey(rows));
		}
		// Draw the groups from `from` up to `to` (without it). Those there already stay.
		show(dom, view, from, to) {
			const label = dom.querySelector(".fkm-ticked-label");
			const there = new Map(); // what a group looks like -> the groups there that look so
			for (const group of dom.querySelectorAll(":scope > .fkm-ghost-group")) {
				if (there.has(group.fkmKey)) there.get(group.fkmKey).push(group);
				else there.set(group.fkmKey, [group]);
			}
			const groups = this.groups.slice(from, to);
			const kept = groups.map((rows, i) => there.get(this.keys[from + i])?.shift() ?? null);
			for (const rest of there.values()) rest.forEach(group => group.remove());
			// The room of those that aren't drawn.
			const height = (first, end) => {
				let sum = 0;
				for (let i = first; i < end; i++) sum += this.heightOf(view, i);
				return sum;
			};
			for (const [side, px] of [["above", height(0, from)], ["below", height(to, this.groups.length)]]) {
				let room = dom.querySelector(`:scope > .fkm-room-${side}`);
				if (!px) room?.remove();
				else {
					room ??= createDiv({ cls: `fkm-room-${side}` });
					room.style.height = `${px}px`;
					if (!room.parentElement) {
						if (side === "above") label.after(room);
						else dom.appendChild(room);
					}
				}
			}
			let at = (dom.querySelector(":scope > .fkm-room-above") ?? label).nextSibling;
			groups.forEach((rows, i) => {
				const group = kept[i] ?? this.drawGroup(rows, view);
				if (group === at) at = at.nextSibling;
				else dom.insertBefore(group, at);
				[...group.children].forEach((el, k) => { el.fkmRow = rows[k]; });
			});
			dom.fkmSection = this;
			dom.fkmFrom = from;
			dom.fkmTo = to;
		}
		// How high a group is: as measured when it was drawn, or reckoned from its text.
		heightOf(view, i) {
			const known = groupHeights.get(view);
			const height = known?.of.get(this.keys[i]);
			if (height !== undefined) return height;
			const rows = this.groups[i];
			if (!known) return 4 + rows.length * 30;
			const { gap, row, line, room, step, pen } = known;
			let sum = gap;
			for (const { text, extra, level } of rows) {
				const lines = [text, ...extra].reduce((n, md) => n + Math.max(1, Math.ceil(pen.measureText(shownText(md, view)).width / Math.max(40, room - level * step))), 0);
				sum += row + (lines - 1) * line;
			}
			known.of.set(this.keys[i], sum);
			return sum;
		}
		// The heights of the groups drawn. With another width or text size, the ones known are void.
		measure(dom, view) {
			const groups = [...dom.querySelectorAll(":scope > .fkm-ghost-group")];
			const text = dom.querySelector(".fkm-ghost-text");
			if (!text) return;
			const style = getComputedStyle(text);
			const width = dom.clientWidth;
			let known = groupHeights.get(view);
			if (known?.width !== width || known.font !== style.font) {
				const el = text.closest(".fkm-ghost-item");
				const pad = getComputedStyle(el);
				const step = el.querySelector(".fkm-indent-step")?.getBoundingClientRect().width || 30;
				const pen = document.createElement("canvas").getContext("2d");
				pen.font = style.font;
				known = { width, font: style.font, of: new Map(), pen, step, line: parseFloat(style.lineHeight) || 20,
					room: el.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight) + el.fkmRow.level * step,
					gap: parseFloat(getComputedStyle(groups[0]).marginTop) || 0,
					row: Math.min(...[...dom.querySelectorAll(".fkm-ghost-item")].map(item => item.getBoundingClientRect().height)) };
				groupHeights.set(view, known);
			}
			for (const group of groups) known.of.set(group.fkmKey, group.getBoundingClientRect().height + known.gap);
		}
		// Scrolled (or changed): draw what's near the screen now. What's on the screen stays where it is.
		follow(dom, view) {
			if (!this.long || !dom.isConnected || !dom.offsetHeight) return;
			const { fkmFrom: from, fkmTo: to } = dom;
			const box = view.scrollDOM.getBoundingClientRect();
			const top = Math.max(box.top, 0);
			const bottom = Math.min(box.bottom, dom.ownerDocument.defaultView.innerHeight);
			const at = dom.getBoundingClientRect();
			if (at.bottom < top - AROUND || at.top > bottom + AROUND) return;
			const drawn = [...dom.querySelectorAll(":scope > .fkm-ghost-group")];
			const near = AROUND / 2;
			if (drawn.length && (from === 0 || drawn[0].getBoundingClientRect().top < top - near)
				&& (to === this.groups.length || drawn[drawn.length - 1].getBoundingClientRect().bottom > bottom + near)) return;
			this.measure(dom, view);
			let y = dom.querySelector(".fkm-ticked-label").getBoundingClientRect().bottom;
			let first = null;
			let end = this.groups.length;
			for (let i = 0; i < this.groups.length; i++) {
				if (y > bottom + AROUND) {
					end = i;
					break;
				}
				y += this.heightOf(view, i);
				if (first === null && y > top - AROUND) first = i;
			}
			first ??= Math.max(0, end - 1);
			end = Math.max(end, first + 1);
			// The row being edited stays.
			if (dom.querySelector(".is-editing")) [first, end] = [Math.min(first, from), Math.max(end, to)];
			const still = drawn.find(group => group.getBoundingClientRect().bottom > top);
			const was = still?.getBoundingClientRect().top;
			this.show(dom, view, first, end);
			if (still?.isConnected && at.top < top) {
				const moved = still.getBoundingClientRect().top - was;
				if (Math.abs(moved) >= 0.5) view.scrollDOM.scrollTop += moved;
			}
			view.requestMeasure();
		}
		label() {
			return `${this.count} ticked item${this.count === 1 ? "" : "s"}`;
		}
		drawRow(group, row, view) {
			const el = group.createDiv({ cls: `fkm-ghost-item ${row.ghost ? "fkm-ghost-parent" : "fkm-ghost-child"}${row.checked ? " fkm-ghost-done" : ""}` });
			const level = Math.min(row.level, MAX_STYLED_DEPTH);
			el.style.setProperty("--fkm-hang", `var(--fkm-hang-${level}, ${31 + 36 * level}px)`);
			el.fkmRow = row;
			// Built like an item's line (see PrefixWidget), so it lines up with the items above.
			const prefix = el.createSpan({ cls: "fkm-prefix" });
			for (let k = 0; k < row.level; k++) prefix.createSpan({ cls: "fkm-indent-step" });
			const box = prefix.createSpan({ cls: "task-list-label fkm-checkbox" }).createEl("input", { type: "checkbox", cls: "task-list-item-checkbox" });
			el.createSpan({ cls: "fkm-gap", text: " " });
			const text = el.createSpan({ cls: "fkm-ghost-text", text: displayText(row, view) });
			if (row.ghost) {
				box.disabled = true;
				return;
			}
			box.checked = row.checked;
			box.setAttribute("aria-label", row.checked ? "Untick" : "Tick");
			box.addEventListener("click", event => {
				event.preventDefault();
				toggle(view, el.fkmRow);
			});
			// The text: shown like the other items' (links and formatting as text), edited as
			// written in the note.
			text.addClass("fkm-ticked-text");
			text.setAttribute("contenteditable", "plaintext-only");
			text.spellcheck = false;
			text.addEventListener("focus", () => {
				el.addClass("is-editing");
				const raw = rawText(el.fkmRow);
				if (text.textContent === raw) return; // the caret stays where it was clicked
				text.textContent = raw;
				const selection = window.getSelection();
				selection?.selectAllChildren(text);
				selection?.collapseToEnd();
			});
			text.addEventListener("blur", () => {
				el.removeClass("is-editing");
				text.textContent = displayText(el.fkmRow, view);
			});
			text.addEventListener("keydown", event => {
				// Enter ends the editing (Shift+Enter: a new line in the item, as in the list).
				if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					text.blur();
				}
			});
			text.addEventListener("input", () => {
				const row = el.fkmRow;
				const value = text.innerText.replace(/\n$/, "");
				if (editTicked(view, row, value)) {
					const [first, ...more] = value.split("\n");
					el.fkmRow = { ...row, text: first, extra: more };
				}
			});
			const x = el.createSpan({ cls: "fkm-delete clickable-icon", attr: { "aria-label": "Delete" } });
			x.addEventListener("mousedown", event => event.preventDefault());
			x.addEventListener("click", event => {
				event.preventDefault();
				deleteItemLine(view, el.fkmRow.line, false);
			});
			x.addEventListener("touchend", event => {
				if (event.cancelable) event.preventDefault();
				deleteItemLine(view, el.fkmRow.line, false);
			}, { passive: false });
		}
		// The section stays, with what changed brought up to date: drawn anew with each tick, a
		// long one took a while.
		updateDOM(dom, view) {
			const editing = dom.querySelector(".fkm-ghost-item.is-editing");
			if (!editing) {
				const label = dom.querySelector(".fkm-ticked-label");
				if (!label) return false;
				let from = 0;
				let to = this.groups.length;
				if (this.long) {
					// The same groups as before, more or less (see follow).
					const drawn = dom.querySelector(":scope > .fkm-ghost-group");
					if (dom.fkmFrom > 0) {
						// (Several can look the same: the nearest one.)
						from = Math.min(dom.fkmFrom, to - 1);
						for (let k = 0; k < to; k++) {
							const same = [from - k, from + k].find(i => this.keys[i] === drawn?.fkmKey);
							if (same === undefined) continue;
							from = same;
							break;
						}
					}
					to = Math.min(to, from + Math.max(dom.fkmTo - dom.fkmFrom, MANY_ROWS / 2) + 1);
				}
				this.show(dom, view, from, to);
				label.setText(this.label());
				dom.fkmShape = this.shape;
				return true;
			}
			// Typing in a ticked item's text changes the note, and so the section: it's kept, with
			// the text being typed.
			if (dom.fkmShape !== this.shape) return false;
			const els = [...dom.querySelectorAll(".fkm-ghost-item")];
			const groups = this.groups.slice(dom.fkmFrom, dom.fkmTo);
			const rows = groups.flat();
			if (els.length !== rows.length) return false;
			dom.querySelector(".fkm-ticked-label").setText(this.label());
			els.forEach((el, i) => {
				el.fkmRow = rows[i];
				if (el !== editing) el.querySelector(".fkm-ghost-text").textContent = displayText(rows[i], view);
			});
			dom.querySelectorAll(":scope > .fkm-ghost-group").forEach((group, i) => { group.fkmKey = this.groupKey(groups[i]); });
			dom.fkmSection = this;
			return true;
		}
		ignoreEvent() {
			return true;
		}
	}

	// Long ticked sections draw their rows as they come near the screen (see TickedSection).
	const sectionsFollow = ViewPlugin.fromClass(class {
		constructor(view) {
			this.view = view;
			this.follow = this.follow.bind(this);
			this.onScroll = event => {
				if (event.target !== view.scrollDOM && event.target.contains(view.dom)) this.follow(); // (the board, say)
			};
			view.scrollDOM.addEventListener("scroll", this.follow, { passive: true });
			// (Shown again, as when a note is opened once more: drawn before it's seen.)
			this.resizeObserver = new ResizeObserver(this.follow);
			this.resizeObserver.observe(view.scrollDOM);
			this.listen();
			this.soon();
		}
		// (A note can be moved to a window of its own.)
		listen() {
			const doc = this.view.dom.ownerDocument;
			if (doc === this.doc) return;
			this.doc?.removeEventListener("scroll", this.onScroll, { capture: true });
			this.doc = doc;
			doc.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
		}
		update(update) {
			if (update.docChanged || update.viewportChanged || update.geometryChanged || update.transactions.length) this.soon();
		}
		soon() {
			this.view.requestMeasure({ key: this, read: () => null, write: this.follow });
		}
		follow() {
			this.listen();
			for (const dom of this.view.contentDOM.querySelectorAll(".fkm-ticked-section")) dom.fkmSection.follow(dom, this.view);
		}
		destroy() {
			this.resizeObserver.disconnect();
			this.view.scrollDOM.removeEventListener("scroll", this.follow);
			this.doc.removeEventListener("scroll", this.onScroll, { capture: true });
		}
	});

	// A link shows the note it leads to by its title (see linkTitle), drawn like the link it is
	// and opening it - written as it is while the cursor is in it, to edit it.
	class LinkTitleWidget extends WidgetType {
		constructor(title, linktext) {
			super();
			this.title = title;
			this.linktext = linktext;
		}
		eq(other) {
			return other.title === this.title && other.linktext === this.linktext;
		}
		toDOM(view) {
			const el = createSpan({ cls: "cm-hmd-internal-link fkm-link-title" });
			el.createSpan({ cls: "cm-underline", text: this.title });
			el.addEventListener("mousedown", event => event.preventDefault()); // (no cursor in it: it opens)
			el.addEventListener("click", event => {
				event.preventDefault();
				const source = view.state.field(obsidian.editorInfoField, false)?.file?.path ?? "";
				void plugin.app.workspace.openLinkText(this.linktext, source, obsidian.Keymap.isModEvent(event));
			});
			return el;
		}
		ignoreEvent() {
			return true;
		}
	}
	const linkTitles = ViewPlugin.fromClass(class {
		constructor(view) {
			this.decorations = this.build(view);
		}
		update(update) {
			if (update.docChanged || update.selectionSet || update.viewportChanged
				|| update.transactions.some(tr => tr.effects.some(e => e.is(refreshEffect)))) this.decorations = this.build(update.view);
		}
		build(view) {
			const { state } = view;
			if (!livePreview(state) || !enabledFor(state) || !plugin.settings.keepTitles) return Decoration.none;
			const source = state.field(obsidian.editorInfoField, false)?.file?.path ?? "";
			const tree = syntaxTree(state);
			const decos = [];
			for (const { from, to } of view.visibleRanges) {
				for (const m of state.doc.sliceString(from, to).matchAll(/(!?)\[\[([^\]\n|#^]+)\]\]/g)) {
					const start = from + m.index;
					const end = start + m[0].length;
					if (m[1] || state.selection.ranges.some(r => r.from <= end && r.to >= start)) continue; // (an embed; the cursor in it)
					if (!tree.resolveInner(start + 2, 1).name.includes("hmd-internal-link")) continue; // (in code, say)
					const title = plugin.linkTitle(m[2], source);
					if (title) decos.push(Decoration.replace({ widget: new LinkTitleWidget(title, m[2]) }).range(start + 2, end - 2));
				}
			}
			return Decoration.set(decos, true);
		}
	}, { decorations: v => v.decorations });

	// Live Preview (true) or Source mode (false, where the raw "- [ ]" stays).
	const livePreview = state => (obsidian.editorLivePreviewField ? state.field(obsidian.editorLivePreviewField, false) !== false : true);

	const build = state => {
		const s = settings();
		if (!enabledFor(state)) return Decoration.none;
		const live = livePreview(state);
		const unit = indentUnit(app);
		const doc = state.doc;
		const decos = [];
		for (const block of findBlocks(doc, unit)) {
			const { items } = block;
			const base = baseDepth(items);
			// Ticked items: hidden in their place, shown in the ticked section instead.
			const { groups, hidden } = tickedLayout(items, s);
			const hiddenRanges = [];
			for (const i of [...hidden].sort((a, b) => a - b)) {
				const first = items[i].line;
				const last = i + 1 < items.length ? items[i + 1].line - 1 : block.toLine;
				const prev = hiddenRanges[hiddenRanges.length - 1];
				if (prev && prev[1] === first - 1) prev[1] = last;
				else hiddenRanges.push([first, last]);
			}
			for (const [first, last] of hiddenRanges) {
				decos.push(Decoration.replace({ block: true }).range(doc.line(first).from, doc.line(last).to));
			}
			items.forEach((item, i) => {
				if (hidden.has(i)) return;
				const depth = Math.min(item.depth, MAX_STYLED_DEPTH);
				const head = doc.line(item.line);
				const boxFrom = head.from + item.indent.length;
				if (live) {
					// "- [ ]"; the space after it stays text: the line always has text the cursor can
					// be in (an empty item too), right where the item's text starts.
					const prefixTo = Math.min(boxFrom + 5, head.to);
					decos.push(Decoration.replace({ widget: new PrefixWidget(item.mark, item.depth, s.dragHandles) }).range(head.from, prefixTo));
					// That space isn't struck through with a ticked item's text.
					if (head.to > prefixTo) decos.push(Decoration.mark({ class: "fkm-gap" }).range(prefixTo, prefixTo + 1));
				} else if (s.dragHandles) {
					// After the indentation, so the grip floats right next to the checkbox.
					decos.push(Decoration.widget({ widget: new GripWidget(), side: -1 }).range(boxFrom));
				}
				if (live) {
					decos.push(Decoration.line({ class: "fkm-item" }).range(head.from));
				}
				if (!s.alignExtraLines) return;
				// Wrapped lines of the item hang exactly under its text - also a text that starts with
				// spaces (two after the checkbox, say): that many spaces further (see styles.css).
				const spaces = item.text.match(/^[  ]*/)[0].length;
				const attributes = spaces ? { style: `--fkm-lead: ${spaces}` } : undefined;
				decos.push(Decoration.line({ class: `fkm-task fkm-depth-${depth}`, attributes }).range(head.from));
				// Extra lines: their leading whitespace becomes a spacer that puts the
				// text under the item's text.
				for (let k = 1; k <= item.extra.length; k++) {
					const line = doc.line(item.line + k);
					if (!line.text.length) continue;
					const lead = line.text.match(/^[ \t]*/)[0];
					decos.push(Decoration.line({ class: `fkm-extra fkm-depth-${depth}${item.checked ? " fkm-done" : ""}`, attributes }).range(line.from));
					const spacer = new SpacerWidget(depth);
					if (!live) continue;
					if (lead.length) decos.push(Decoration.replace({ widget: spacer }).range(line.from, line.from + lead.length));
					// No indentation to stand in for: in front of the line's start, so the cursor
					// there is drawn at the text, not left of the checkboxes.
					else decos.push(Decoration.widget({ widget: spacer, side: -1 }).range(line.from));
				}
			});
			const count = groups.reduce((sum, rows) => sum + rows.filter(row => !row.ghost).length, 0);
			if (count) {
				// In front of the next line, if there is one: hung on the end of the list's last line,
				// it made the editor of Obsidian 1.16 miss the line break behind it - what was typed in
				// that line took the break away, and the text below came into the item.
				const under = block.toLine < doc.lines;
				const section = Decoration.widget({ widget: new TickedSection(count, groups), block: true, side: under ? -1 : 1 });
				decos.push(section.range(under ? doc.line(block.toLine + 1).from : doc.line(block.toLine).to));
			}
		}
		return Decoration.set(decos, true);
	};

	const decorations = StateField.define({
		create: state => build(state),
		update: (decos, tr) => (tr.docChanged || tr.effects.some(e => e.is(refreshEffect))
			|| livePreview(tr.startState) !== livePreview(tr.state) ? build(tr.state) : decos),
		// The checkboxes (and the hidden ticked sub-items) count as one character for the cursor.
		// Top priority, so the checkbox wins over Obsidian's own drawing of "- [ ]".
		provide: field => [Prec.highest(EditorView.decorations.from(field)), EditorView.atomicRanges.of(view => view.state.field(field))],
	});

	// Keep's "Note" in grey while the note has no text yet.
	class PlaceholderWidget extends WidgetType {
		eq() {
			return true;
		}
		toDOM() {
			return createSpan({ cls: "fkm-placeholder", text: "Note" });
		}
		ignoreEvent() {
			return false;
		}
	}
	const notePlaceholder = StateField.define({
		create: state => placeholderFor(state),
		update: (deco, tr) => (tr.docChanged ? placeholderFor(tr.state) : deco),
		provide: field => EditorView.decorations.from(field),
	});
	function placeholderFor(state) {
		if (!livePreview(state) || !enabledFor(state) || !settings().keepTitles) return Decoration.none;
		const doc = state.doc;
		const start = bodyStart(doc);
		if (doc.sliceString(start).trim()) return Decoration.none;
		return Decoration.set([Decoration.widget({ widget: new PlaceholderWidget(), side: 1 }).range(start)]);
	}

	// The note's properties (front matter, hidden like in Keep) are no text to type in:
	// typing, Enter, Backspace or a paste never change them, and the cursor never goes
	// there - a new line at the very start of a note used to break them open.
	// The properties stay the first thing in the note, whole: nothing typed, pasted, dropped
	// or deleted lands in front of them or in them (not even at their very edges), and the
	// cursor goes below them whenever they come or change - a title given to a new note used
	// to put them in under the cursor, and what was typed next landed in front of them.
	const userEdit = tr => ["input", "delete", "move", "drop"].some(e => tr.isUserEvent(e));
	const keepPropertiesClosed = [
		EditorState.changeFilter.of(tr => {
			if (!tr.docChanged || !userEdit(tr)) return true;
			const start = bodyStart(tr.startState.doc);
			return start > 0 ? [0, start - 1] : true;
		}),
		EditorState.transactionFilter.of(tr => {
			if (!(tr.selection || tr.docChanged) || !enabledFor(tr.state)) return tr;
			const start = bodyStart(tr.newDoc);
			const sel = tr.newSelection;
			if (!start || sel.ranges.every(r => r.from >= start)) return tr;
			const ranges = sel.ranges.map(r => EditorSelection.range(Math.max(r.anchor, start), Math.max(r.head, start)));
			return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }];
		}),
	];
	// What's typed, pasted, dropped or deleted at the properties' very edges goes below them.
	// (Its own filter, before keepCursorOut's: the cursor it leaves is put right too.)
	const keepPropertiesFirst = EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || !userEdit(tr) || !enabledFor(tr.startState)) return tr;
		const start = bodyStart(tr.startState.doc);
		if (!start) return tr;
		let touches = false;
		tr.changes.iterChangedRanges(fromA => {
			if (fromA < start) touches = true;
		});
		if (!touches) return tr;
		const parts = [];
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			parts.push({ from: Math.max(fromA, start), to: Math.max(toA, start), insert: inserted });
		});
		const changes = ChangeSet.of(parts.filter(p => p.from < p.to || p.insert.length), tr.startState.doc.length);
		if (changes.empty) return [];
		return { changes, selection: EditorSelection.cursor(changes.mapPos(start, 1)), userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true };
	});

	// The item the cursor is in (its first line), for Keep's ×.
	const currentItem = StateField.define({
		create: state => markCurrent(state),
		update: (deco, tr) => (tr.docChanged || tr.selection ? markCurrent(tr.state) : deco),
		provide: field => EditorView.decorations.from(field),
	});
	function markCurrent(state) {
		if (!livePreview(state) || !enabledFor(state)) return Decoration.none;
		const doc = state.doc;
		const lineNo = doc.lineAt(state.selection.main.head).number;
		const block = findBlock(doc, lineNo, indentUnit(app));
		const item = block?.items.find(i => i.line <= lineNo && lineNo <= i.line + i.extra.length);
		if (!item) return Decoration.none;
		return Decoration.set([Decoration.line({ class: "fkm-current" }).range(doc.line(item.line).from)]);
	}

	// Like Keep, the cursor never goes into "- [ ]": a click or arrow key that would
	// put it there puts it at the start of the item's text instead, and Left at the
	// start of an item's text goes to the end of the line above.
	const prefixEnd = line => {
		const m = TASK_RE.exec(line.text);
		return m ? Math.min(line.from + m[1].length + 6, line.to) : null;
	};
	// Where the text of a checklist line starts: after "- [ ] " on an item's line, after
	// the indentation on an item's extra line (Shift+Enter); null on other lines. An extra
	// line without indentation (another app's, say) is the item's all the same, as in
	// findBlocks and Markdown: everything here must read the lines the same way.
	const textStart = (doc, line) => {
		const end = prefixEnd(line);
		if (end !== null) return end;
		const block = findBlock(doc, line.number, indentUnit(app));
		if (!block || block.items.some(item => item.line === line.number)) return null;
		return line.from + line.text.match(/^[ \t]*/)[0].length;
	};
	const keepCursorOut = EditorState.transactionFilter.of(tr => {
		// Also after an edit that carries the cursor along (it could end up between the
		// checkbox and the text, where typing breaks the item open into "- [ ]x").
		if (!(tr.selection || tr.docChanged) || !livePreview(tr.state) || !enabledFor(tr.state)) return tr;
		const doc = tr.newDoc;
		let changed = false;
		const fix = pos => {
			const line = doc.lineAt(pos);
			const end = textStart(doc, line);
			if (end === null || pos >= end) return pos;
			changed = true;
			return end;
		};
		// A ticked item is hidden in its place (it's shown in the ticked section): a cursor in
		// it - say, in the item just ticked - goes to the end of the item shown above it.
		const out = pos => {
			const line = doc.lineAt(pos);
			const block = findBlock(doc, line.number, indentUnit(app));
			if (!block) return pos;
			const hiddenSet = hiddenLines(block, settings());
			if (!hiddenSet.has(line.number)) return pos;
			changed = true;
			for (let n = line.number - 1; n >= block.fromLine; n--) if (!hiddenSet.has(n)) return doc.line(n).to;
			// Nothing shown above it in the list: the start of the first item shown below.
			for (let n = line.number + 1; n <= block.toLine; n++) {
				if (!hiddenSet.has(n)) return textStart(doc, doc.line(n)) ?? doc.line(n).from;
			}
			// Every item is ticked: just above the list (below the properties), or just under it.
			if (block.fromLine > 1 && doc.line(block.fromLine - 1).to >= bodyStart(doc)) return doc.line(block.fromLine - 1).to;
			return block.toLine < doc.lines ? doc.line(block.toLine + 1).from : pos;
		};
		// Only a plain cursor: a selection may start at a line's start (the checkbox stays drawn anyway).
		const sel = tr.newSelection;
		const ranges = sel.ranges.map(r => (r.empty ? EditorSelection.cursor(out(fix(r.head, true))) : r));
		if (!changed) return tr;
		return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }];
	});

	// Undo and Redo bring back where the cursor was without the editor's filters (CodeMirror's
	// history skips them): put right the same way, at once (never in front of an item's text, in
	// a ticked item out of sight or in the properties).
	const cursorAfterHistory = ViewPlugin.fromClass(class {
		update(update) {
			if (!update.transactions.some(tr => tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return;
			const view = update.view;
			queueMicrotask(() => {
				if (view.dom.isConnected) view.dispatch({ selection: view.state.selection });
			});
		}
	});

	// Typing right after "- [ ]" (before the space that follows it) would break the item
	// open into plain text with brackets: what's typed there goes to the item's text.
	const keepPrefixWhole = EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || !tr.isUserEvent("input") || !livePreview(tr.startState) || !enabledFor(tr.startState)) return tr;
		const doc = tr.startState.doc;
		let count = 0;
		let moved = null;
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			count++;
			const line = doc.lineAt(fromA);
			const end = prefixEnd(line);
			if (fromA === toA && end !== null && fromA === end - 1 && doc.sliceString(fromA, end) === " ") {
				moved = { from: end, insert: inserted.toString() };
			}
		});
		if (count !== 1 || !moved) return tr;
		return { changes: moved, selection: EditorSelection.cursor(moved.from + moved.insert.length), userEvent: "input.type" };
	});

	// Enter in a checklist always works like Keep's - Obsidian's list rules (an empty
	// item moves out a level, then ends the list) never apply here:
	//  - at the end of an item: a new item at its level; if it has sub-items, a new
	//    first sub-item (a new item there would take the sub-items over)
	//  - on an empty item: another empty item
	//  - in the middle of the text: the item splits in two
	//  - at the start of the text: a new empty item above
	//  - at the start of one of its further lines (Shift+Enter's): the item splits there,
	//    that line starts the new item, and no empty line stays behind
	// The change to make, or null where Obsidian's own Enter applies.
	const enterChange = state => {
		if (state.selection.ranges.length > 1 || !livePreview(state) || !enabledFor(state)) return null;
		const unit = indentUnit(app);
		const doc = state.doc;
		const sel = state.selection.main;
		const lineNo = doc.lineAt(sel.from).number;
		const block = findBlock(doc, lineNo, unit);
		const index = block ? block.items.findIndex(i => i.line <= lineNo && lineNo <= i.line + i.extra.length) : -1;
		if (index < 0) return null;
		const item = block.items[index];
		const head = doc.line(item.line);
		const start = textStart(doc, head) ?? head.to;
		const last = doc.line(item.line + item.extra.length);
		const bullet = parseTask(head.text, unit)?.bullet ?? "-";
		const pad = depth => (unit.useTab ? "\t".repeat(depth) : " ".repeat(unit.tabSize * depth));
		const change = (changes, anchor) => ({ changes, selection: { anchor }, userEvent: "input", scrollIntoView: true });
		if (sel.empty && hiddenLines(block, settings()).has(lineNo)) {
			// In the ticked section (every item is ticked): a new item under the list.
			const at = doc.line(block.toLine).to;
			const insert = `\n${pad(baseDepth(block.items))}${bullet} [ ] `;
			return change({ from: at, insert }, at + insert.length);
		}
		if (sel.empty && lineNo === item.line && sel.from <= start && item.text.trim()) {
			const insert = `${pad(item.depth)}${bullet} [ ] \n`;
			return change({ from: head.from, insert }, sel.from + insert.length);
		}
		const lineStart = lineNo > item.line ? textStart(doc, doc.line(lineNo)) : null;
		if (lineStart !== null && sel.from <= lineStart) {
			let n = lineNo - 1;
			while (n > item.line && !doc.line(n).text) n--; // (left there, it would end the list)
			const prev = doc.line(n);
			const insert = `\n${pad(item.depth)}${bullet} [${item.mark}] `;
			// (What's selected can end in front of the next item's text: its "- [ ]" stays out of this one's.)
			const to = sel.empty ? sel.to : besideBoxes(doc, sel.from, sel.to, insert).to;
			return change({ from: prev.to, to: Math.max(lineStart, to), insert }, prev.to + insert.length);
		}
		const from = Math.max(sel.from, start);
		const atEnd = sel.to >= last.to;
		const next = block.items[index + 1];
		const subEnd = descendantsEnd(block.items, index);
		if (atEnd && subEnd > index + 1) {
			// All its sub-items are in the ticked section: the list looks flat here, so
			// a new item at its level, after them.
			const hidden = tickedLayout(block.items, settings()).hidden;
			let allHidden = true;
			for (let k = index + 1; k < subEnd; k++) if (!hidden.has(k)) allHidden = false;
			if (allHidden) {
				const lastSub = block.items[subEnd - 1];
				const at = doc.line(lastSub.line + lastSub.extra.length).to;
				const changes = state.changes([
					{ from, to: Math.max(from, sel.to) },
					{ from: at, insert: `\n${pad(item.depth)}${bullet} [ ] ` },
				]);
				return change(changes, changes.mapPos(at, 1));
			}
		}
		const depth = atEnd && next && next.depth > item.depth ? item.depth + 1 : item.depth;
		const mark = atEnd ? " " : item.mark; // the second half of a ticked item stays ticked
		const insert = `\n${pad(depth)}${bullet} [${mark}] `;
		return change({ from, to: Math.max(from, sel.to), insert }, from + insert.length);
	};

	// Line breaks that don't come as the Enter key follow the same rules: an iPhone's Return
	// doesn't always (CodeMirror lets it through as typed text, e.g. right after an
	// autocorrection), nor do dictation, input methods or dropped text. A line break at
	// the end of what's typed works like Enter; other lines that come into an item become
	// lines of the item, lined up with its text. Never a line without indentation there:
	// nothing lined it up, and typed empty it ended the list (its ticked items then showed
	// in between).
	const keepLineBreaks = EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || !tr.isUserEvent("input") || !livePreview(tr.startState) || !enabledFor(tr.startState)) return tr;
		const parts = [];
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => parts.push({ fromA, toA, fromB, toB, text: inserted.toString() }));
		if (!parts.some(part => part.text.includes("\n"))) return tr;
		const unit = indentUnit(app);
		const doc = tr.newDoc;
		// A line the break made that is neither an item nor indented.
		const bare = text => !parseTask(text, unit) && !isIndented(text);
		const one = parts[0];
		if (parts.length === 1 && one.text.endsWith("\n") && !one.text.slice(0, -1).includes("\n") && !parseTask(doc.lineAt(one.toB).text, unit)) {
			const typed = { changes: { from: one.fromA, to: one.toA, insert: one.text.slice(0, -1) }, selection: { anchor: one.fromA + one.text.length - 1 } };
			const enter = enterChange(tr.startState.update({ ...typed, filter: false }).state);
			if (enter) return [{ ...typed, userEvent: tr.annotation(Transaction.userEvent) }, { ...enter, sequential: true }];
		}
		const before = tr.startState.doc;
		const blocks = findBlocks(before, unit);
		const indents = [];
		for (const part of parts) {
			if (!part.text.includes("\n")) continue;
			const n = before.lineAt(part.fromA).number;
			const block = blocks.find(b => b.fromLine <= n && n <= b.toLine);
			const item = block ? [...block.items].reverse().find(i => i.line <= n) : null;
			if (!item) continue;
			const indent = unit.useTab ? "\t".repeat(item.depth + 1) : " ".repeat(unit.tabSize * (item.depth + 1));
			for (let k = doc.lineAt(part.fromB).number + 1; k <= doc.lineAt(part.toB).number; k++) {
				const line = doc.line(k);
				if (bare(line.text)) indents.push({ from: line.from, insert: indent });
			}
		}
		if (!indents.length) return tr;
		return [tr, { changes: indents, sequential: true }];
	});

	// What's typed where a list has no place to show it starts a new item, like in Keep:
	//  - on the empty line right under a list (as text there it would be a line of the last
	//    item, and out of sight with it if that's in the ticked section)
	//  - in an item in the ticked section (the cursor waits there when every item is ticked
	//    and there's no line under the list); deleting there deletes nothing
	// Not what begins a list, heading, quote or table of its own.
	const newItemHere = EditorState.transactionFilter.of(tr => {
		const state = tr.startState;
		const sel = state.selection.main;
		const deletes = tr.isUserEvent("delete.backward") || tr.isUserEvent("delete.forward");
		if (!tr.docChanged || !(deletes || tr.isUserEvent("input")) || tr.annotation(tickedEdit) || !sel.empty || !livePreview(state) || !enabledFor(state)) return tr;
		const doc = state.doc;
		const unit = indentUnit(app);
		const line = doc.lineAt(sel.head);
		const inside = findBlock(doc, line.number, unit);
		const hidden = !!inside && hiddenLines(inside, settings()).has(line.number);
		if (deletes) return hidden ? [] : tr;
		const under = !inside && !line.text && line.number > 1 ? findBlock(doc, line.number - 1, unit) : null;
		const block = hidden ? inside : under;
		if (!block) return tr;
		let typed = null;
		let count = 0;
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			count++;
			if (fromA === sel.head && toA === sel.head) typed = { text: inserted.toString(), afterCursor: Math.max(0, toB - tr.newSelection.main.head) };
		});
		if (count !== 1 || !typed || typed.text.startsWith("\n")) return tr;
		if (!typed.text.trim()) return hidden ? [] : tr;
		const [first, ...more] = typed.text.split("\n");
		const isItem = parseTask(first, unit) !== null;
		if (under && (isItem || /^[-*+>|#]/.test(first))) return tr;
		const top = block.items.find(item => item.depth === baseDepth(block.items));
		const inner = unit.useTab ? "\t".repeat(top.depth + 1) : " ".repeat(unit.tabSize * (top.depth + 1));
		const lines = [isItem ? first : `${top.indent}${top.bullet} [ ] ${first.trimStart()}`,
			...more.map(text => (parseTask(text, unit) || isIndented(text) ? text : inner + text))];
		// An indented list right below stays a list of its own - the empty line stays, between them:
		// its items would become sub-items of the new one, and ticked ones come up into sight.
		const below = under && line.number < doc.lines ? parseTask(doc.line(line.number + 1).text, unit) : null;
		const above = !under || below && below.depth > (parseTask(lines[0], unit)?.depth ?? 0);
		const at = !above ? line.from : under ? line.from - 1 : doc.line(block.toLine).to;
		const insert = (above ? "\n" : "") + lines.join("\n");
		return {
			changes: { from: at, insert },
			selection: { anchor: at + insert.length - typed.afterCursor },
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: true,
		};
	});

	// An item's lines stay its lines, and the list one list:
	//  - typed on an empty line of an item, the text gets the item's indentation (without, it
	//    was a stray line of its own)
	//  - a line of an item emptied (Backspace, Delete) keeps the indentation: empty, it ended
	//    the list there, and the rest became a list of its own
	//  - text that comes to a line right under a list (in front of a "- " list there, say)
	//    never joins a ticked item out of sight - it vanished into the ticked section: a blank
	//    line keeps it apart
	const keepItemLines = EditorState.transactionFilter.of(tr => {
		const state = tr.startState;
		const sel = state.selection.main;
		if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete")) || tr.annotation(tickedEdit) || tr.annotation(clickEdit)
			|| state.selection.ranges.length > 1 || !sel.empty || !livePreview(state) || !enabledFor(state)) return tr;
		const unit = indentUnit(app);
		const doc = state.doc;
		const line = doc.lineAt(sel.head);
		const inside = findBlock(doc, line.number, unit);
		const now = tr.newDoc.lineAt(tr.newSelection.main.head);
		if (now.number !== line.number) return tr;
		if (inside) {
			if (inside.items.some(item => item.line === line.number) || hiddenLines(inside, settings()).has(line.number)) return tr;
			const owner = [...inside.items].reverse().find(item => item.line < line.number);
			const indent = unit.useTab ? "\t".repeat(owner.depth + 1) : " ".repeat(unit.tabSize * (owner.depth + 1));
			const typedOnEmpty = tr.isUserEvent("input") && !line.text && now.text && !isIndented(now.text) && !parseTask(now.text, unit);
			const emptied = tr.isUserEvent("delete") && line.text && !isIndented(line.text) && !now.text && line.number < inside.toLine;
			return typedOnEmpty || emptied ? [tr, { changes: { from: now.from, insert: indent }, sequential: true }] : tr;
		}
		if (!line.text || line.number < 2 || !findBlock(doc, line.number - 1, unit)) return tr;
		const after = findBlock(tr.newDoc, now.number, unit);
		if (!after || after.items.some(item => item.line === now.number) || !hiddenLines(after, settings()).has(now.number)) return tr;
		return [tr, { changes: { from: now.from, insert: "\n" }, sequential: true }];
	});

	// What replacing `from`-`to` with `insert` comes to when what's selected starts or ends in
	// front of an item's text (a triple click takes the whole line, Shift+Right at a line's end
	// goes to the start of the next): the text is replaced, the "- [ ]" is not part of it. Taken
	// along, the item lost its checkbox; cut off from its line, a "- [ ]" stayed in the text.
	//  - the whole note, whole lines deleted, or replaced by whole lines: that's fine
	//  - whole lines typed over: one item with what's typed, the line after stays its own
	//  - the end in front of the next item's text: that text joins what's before the selection
	const besideBoxes = (doc, from, to, insert) => {
		const first = doc.lineAt(from);
		const last = doc.lineAt(to);
		const text = textStart(doc, first);
		const nextText = textStart(doc, last);
		const atStart = text !== null ? from < text : from === first.from;
		const wholeLines = atStart && to === last.from && last.number > first.number;
		const linesIn = insert.endsWith("\n");
		if (last.number > first.number && from <= bodyStart(doc) && to === doc.length) return { from, to };
		if (wholeLines && (!insert || linesIn)) return { from: first.from, to };
		if (atStart && text !== null) from = parseTask(insert.split("\n")[0], indentUnit(app)) ? first.from : text;
		if (nextText !== null && to < nextText) to = linesIn ? last.from : wholeLines ? to - 1 : nextText;
		return { from: Math.min(from, to), to };
	};

	// Deleting what's selected - typing over it, Enter, a paste, Backspace, Delete, Cut -
	// leaves the ticked items in it, out of sight, as they are (see keptTicked), and the
	// checkboxes at its ends (see besideBoxes).
	const keepTicked = EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
		if (tr.annotation(ownEdit) || tr.annotation(tickedEdit) || tr.annotation(clickEdit)) return tr;
		const state = tr.startState;
		const ranges = state.selection.ranges.filter(range => !range.empty);
		if (!ranges.length || !livePreview(state) || !enabledFor(state)) return tr;
		const unit = indentUnit(app);
		const s = settings();
		const dents = tr.isUserEvent("input.indent") || tr.isUserEvent("delete.dedent");
		const parts = [];
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			const selected = ranges.some(range => fromA < range.to && toA > range.from);
			const insert = inserted.toString();
			// (Not a change of another kind while text is selected: its lines outdented, say.)
			// Changed by the browser (a word suggested on a phone, say), a selection that ends on an
			// empty line takes the line break after it along: not that one.
			const replaced = !dents && toA > fromA ? ranges.find(range => fromA >= range.from && fromA < range.to
				&& (toA === range.to || toA === range.to + 1 && !state.doc.lineAt(range.to).length)) : null;
			let { from, to } = replaced ? besideBoxes(state.doc, fromA, replaced.to, insert) : { from: fromA, to: toA };
			const hit = selected ? keptTicked(state.doc, from, to, unit, s) : null;
			if (replaced && hit && hit.from < hit.to && (hit.from !== from || hit.to !== to)) Object.assign(hit, besideBoxes(state.doc, hit.from, hit.to, insert));
			if (hit) ({ from, to } = hit);
			parts.push({ fromA, toA, from, to, insert, hit, replaced });
		});
		const hits = parts.filter(part => part.hit);
		if (!hits.length) {
			if (!parts.some(part => part.from !== part.fromA || part.to !== part.toA)) return tr;
			if (parts.every(part => part.from === part.to && !part.insert)) return []; // (only a "- [ ]" was selected)
			const changes = ChangeSet.of(parts.map(({ from, to, insert }) => ({ from, to, insert })), state.doc.length);
			const cursors = ranges.map(range => EditorSelection.cursor(changes.mapPos(parts.find(part => part.replaced === range)?.to ?? range.to, 1)));
			return { changes, selection: EditorSelection.create(cursors), userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true };
		}
		const [part] = hits;
		const { hit } = part;
		const clipped = hit.from !== part.fromA || hit.to !== part.toA;
		// Several selections at once with ticked items in them, or nothing seen selected: rather nothing.
		if (hits.length > 1 || (clipped && parts.length > 1) || hit.from > hit.to || (hit.from === hit.to && !part.insert)) return [];
		const changes = clipped ? ChangeSet.of({ from: hit.from, to: hit.to, insert: part.insert }, state.doc.length) : tr.changes;
		const end = changes.mapPos(hit.to, 1);
		const done = clipped
			? { changes, selection: EditorSelection.cursor(end), userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true }
			: tr;
		if (!hit.kept.length) return done;
		const doc = clipped ? changes.apply(state.doc) : tr.newDoc;
		return [done, { changes: placeTicked(doc, end, hit.kept, unit), sequential: true }];
	});

	// Typing (or deleting) over what's selected when it goes over several lines, or a checkbox
	// is at its ends: done here, not by the browser - it changed what's drawn first, and what
	// the editor read back from that could bring in a "- [ ]" of the items drawn around ticked
	// ones out of sight (an extra empty item), or lack the line break after an empty line (the
	// next item's "- [ ]" was in the text then).
	const keepTickedInput = EditorView.domEventHandlers({
		beforeinput(event, view) {
			const { state } = view;
			const sel = state.selection;
			if (sel.ranges.length > 1 || sel.main.empty || view.composing || !livePreview(state) || !enabledFor(state)) return false;
			const type = event.inputType;
			let insert;
			if (type === "insertText" || type === "insertReplacementText") insert = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
			else if (type.startsWith("delete")) insert = "";
			else return false; // (Enter, a paste: handled by their own keys and events)
			const { from, to } = sel.main;
			const beside = besideBoxes(state.doc, from, to, insert);
			if (beside.from === from && beside.to === to && state.doc.lineAt(from).number === state.doc.lineAt(to).number) return false;
			event.preventDefault();
			view.dispatch(state.replaceSelection(insert), { userEvent: insert ? "input.type" : "delete.selection", scrollIntoView: true });
			return true;
		},
	});

	// Cut: what's seen goes to the clipboard and away, the ticked items in it stay (as above;
	// in the clipboard too, they'd come back twice with a paste).
	const keepTickedCut = EditorView.domEventHandlers({
		cut(event, view) {
			const { state } = view;
			const sel = state.selection;
			if (sel.ranges.length > 1 || sel.main.empty || !event.clipboardData || !livePreview(state) || !enabledFor(state)) return false;
			const hit = keptTicked(state.doc, sel.main.from, sel.main.to, indentUnit(app), settings());
			if (!hit) return false;
			let text = "";
			let pos = hit.from;
			for (const h of hit.kept) {
				text += state.doc.sliceString(pos, h.from);
				pos = h.to + 1;
			}
			if (pos < hit.to) text += state.doc.sliceString(pos, hit.to);
			event.preventDefault();
			event.clipboardData.clearData();
			event.clipboardData.setData("text/plain", text);
			view.dispatch({ changes: { from: sel.main.from, to: sel.main.to }, scrollIntoView: true, userEvent: "delete.cut" });
			return true;
		},
	});

	// Keep-style keys in checklists:
	//  - Enter: Keep's rules (see below), never Obsidian's list rules.
	//  - Shift+Enter starts a new line inside the item, lined up with its text.
	//  - Backspace at the start of an item's text (or of a line inside an item) joins
	//    it to the line above (an empty item disappears), instead of breaking up the
	//    "- [ ]" or the indentation.
	//  - Delete at the end of a line joins the next item's text (or line) to it.
	//  - Ctrl/Cmd+A selects the note's text, not its properties.
	const keepKeys = Prec.highest(keymap.of([
		{
			// Left at the start of an item's text: to the end of the line above.
			key: "ArrowLeft",
			run: view => {
				const { state } = view;
				const sel = state.selection.main;
				if (state.selection.ranges.length > 1 || !sel.empty || !livePreview(state) || !enabledFor(state)) return false;
				const line = state.doc.lineAt(sel.head);
				if (textStart(state.doc, line) !== sel.head || line.from <= bodyStart(state.doc)) return false;
				view.dispatch({ selection: { anchor: line.from - 1 }, userEvent: "select", scrollIntoView: true });
				return true;
			},
		},
		{
			key: "Backspace",
			run: view => {
				const { state } = view;
				const sel = state.selection.main;
				if (state.selection.ranges.length > 1 || !sel.empty || !livePreview(state) || !enabledFor(state)) return false;
				const line = state.doc.lineAt(sel.head);
				if (textStart(state.doc, line) !== sel.head) return false;
				if (line.from <= bodyStart(state.doc)) return true; // the very first item: nothing to join to
				// The line above as shown: ticked items in between are in the ticked section.
				const block = findBlock(state.doc, line.number, indentUnit(app));
				const hiddenSet = block ? hiddenLines(block, settings()) : new Set();
				if (hiddenSet.has(line.number)) return true;
				let n = line.number - 1;
				while (n > 1 && hiddenSet.has(n)) n--;
				if (n < 1 || state.doc.line(n).from < bodyStart(state.doc) || hiddenSet.has(n)) return true;
				const prev = state.doc.line(n);
				if (isBlank(prev.text)) {
					// An empty line above goes away; the item keeps its checkbox.
					view.dispatch({ changes: { from: prev.from, to: prev.to + 1 }, selection: { anchor: sel.head - (prev.to + 1 - prev.from) }, userEvent: "delete.backward", scrollIntoView: true });
					return true;
				}
				// The item's text (and its further lines) joins the end of that line, its sub-items
				// follow: left behind, they'd be under a ticked item, out of sight.
				const found = block?.items.find(i => i.line === line.number);
				const end = !found ? line.to : state.doc.line(n < line.number - 1 ? lastLineOf(block, found) : found.line + found.extra.length).to;
				const changes = state.changes([{ from: prev.to, insert: state.doc.sliceString(sel.head, end) }, { from: line.from - 1, to: end }]);
				view.dispatch({ changes, selection: { anchor: prev.to }, userEvent: "delete.backward", scrollIntoView: true });
				return true;
			},
		},
		{
			key: "Delete",
			run: view => {
				const { state } = view;
				const sel = state.selection.main;
				if (state.selection.ranges.length > 1 || !sel.empty || !livePreview(state) || !enabledFor(state)) return false;
				const line = state.doc.lineAt(sel.head);
				if (sel.head !== line.to || line.number >= state.doc.lines) return false;
				// The line below as shown: ticked items in between are in the ticked section.
				const block = findBlock(state.doc, line.number + 1, indentUnit(app));
				const hiddenSet = block ? hiddenLines(block, settings()) : new Set();
				let n = line.number + 1;
				while (n < state.doc.lines && hiddenSet.has(n)) n++;
				// Out of sight up to the end of the list: nothing to join.
				if (hiddenSet.has(n) || (n > line.number + 1 && n > block.toLine)) return true;
				const next = state.doc.line(n);
				const end = textStart(state.doc, next);
				if (end === null) return false;
				if (isBlank(line.text)) {
					// An empty line goes away; the item below keeps its checkbox.
					view.dispatch({ changes: { from: line.from, to: line.to + 1 }, selection: { anchor: end - (line.to + 1 - line.from) }, userEvent: "delete.forward" });
					return true;
				}
				// The next item's text (and its further lines) joins the end of this line, its
				// sub-items follow (see Backspace).
				const found = block?.items.find(i => i.line === n);
				const nextEnd = found ? state.doc.line(lastLineOf(block, found)).to : next.to;
				if (n === line.number + 1) {
					view.dispatch({ changes: { from: line.to, to: end }, userEvent: "delete.forward" });
					return true;
				}
				const changes = state.changes([{ from: line.to, insert: state.doc.sliceString(end, nextEnd) }, { from: next.from - 1, to: nextEnd }]);
				view.dispatch({ changes, selection: { anchor: line.to }, userEvent: "delete.forward" });
				return true;
			},
		},
		{
			key: "Enter",
			run: view => {
				const change = enterChange(view.state);
				if (!change) return false;
				view.dispatch(change);
				return true;
			},
		},
		{
			key: "Shift-Enter",
			run: view => {
				const { state } = view;
				if (state.selection.ranges.length > 1 || !livePreview(state) || !enabledFor(state)) return false;
				const unit = indentUnit(app);
				const line = state.doc.lineAt(state.selection.main.head);
				const block = findBlock(state.doc, line.number, unit);
				const item = block ? [...block.items].reverse().find(i => i.line <= line.number) : null;
				if (!item) return false; // not in a checklist: Obsidian's usual Shift+Enter
				const indent = unit.useTab ? "\t".repeat(item.depth + 1) : " ".repeat(unit.tabSize * (item.depth + 1));
				view.dispatch(state.replaceSelection(`\n${indent}`), { userEvent: "input", scrollIntoView: true });
				return true;
			},
		},
		{
			key: "Mod-a",
			run: view => {
				const from = bodyStart(view.state.doc);
				if (!from) return false;
				const to = view.state.doc.length;
				const sel = view.state.selection.main;
				// A second Ctrl+A selects everything, as usual.
				if (sel.from === from && sel.to === to) return false;
				view.dispatch({ selection: { anchor: from, head: to }, userEvent: "select", annotations: ownSelect.of(true) });
				return true;
			},
		},
	]));

	// Phones: "Select All" in an item selects its text, like in Keep, where every item
	// is a text of its own. The phone's Select All selects everything the editor has
	// drawn - in a long note only the part around what's on screen, not the whole note -
	// so that is what's recognised: a selection covering all of it, made in one step from
	// a cursor or selection in an item. Selections being made are left alone (correcting
	// them would break off the phone's own selecting).
	const itemOf = (doc, pos) => {
		const lineNo = doc.lineAt(pos).number;
		const block = findBlock(doc, lineNo, indentUnit(app));
		const item = block?.items.find(i => i.line <= lineNo && lineNo <= i.line + i.extra.length);
		if (!item) return null;
		const from = textStart(doc, doc.line(item.line));
		const to = doc.line(item.line + item.extra.length).to;
		return from === null ? null : { from, to };
	};
	const selectAllInItem = ViewPlugin.fromClass(class {
		update(update) {
			if (!obsidian.Platform.isMobile || !update.selectionSet || update.docChanged) return;
			if (update.transactions.some(tr => tr.annotation(ownSelect))) return;
			const { state, view } = update;
			if (!livePreview(state) || !enabledFor(state)) return;
			const sel = state.selection.main;
			if (sel.empty) return;
			const doc = state.doc;
			const drawnFrom = Math.max(view.viewport.from, bodyStart(doc));
			const drawnTo = Math.min(view.viewport.to, doc.length);
			if (sel.from > drawnFrom || sel.to < drawnTo) return;
			const before = update.startState.selection.main;
			const item = itemOf(doc, Math.min(before.head, doc.length));
			if (!item || (sel.from === item.from && sel.to === item.to)) return;
			setTimeout(() => {
				if (!view.dom.isConnected || view.state.selection.main.from !== sel.from || view.state.selection.main.to !== sel.to) return;
				view.dispatch({ selection: EditorSelection.range(item.from, item.to), annotations: ownSelect.of(true) });
			}, 0);
		}
	});

	// Ticking or unticking an item (same line, only the tick changed): tick its sub-items
	// along, untick the items it's under - like Keep. All one change, so that one undo takes
	// it back (made a moment later, it took two). Nothing moves (see tickedLayout).
	const tickAlong = EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || tr.annotation(ownEdit)) return tr;
		const s = settings();
		if (!s.sinkTicked && !s.tickSubItems) return tr;
		const unit = indentUnit(app);
		const doc = tr.newDoc;
		let toggled = null;
		tr.changes.iterChanges((fromA, toA, fromB, toB) => {
			if (toggled !== null) return;
			const oldLine = tr.startState.doc.lineAt(fromA);
			const newLine = doc.lineAt(fromB);
			if (toA > oldLine.to || toB > newLine.to) return;
			const before = parseTask(oldLine.text, unit);
			const after = parseTask(newLine.text, unit);
			if (before && after && before.checked !== after.checked && before.text === after.text && before.depth === after.depth) {
				toggled = newLine.number;
			}
		});
		if (toggled === null || !enabledFor(tr.startState)) return tr;
		const block = findBlock(doc, toggled, unit);
		const index = block ? block.items.findIndex(item => item.line === toggled) : -1;
		if (index < 0) return tr;
		const items = block.items.map(item => ({ ...item }));
		if (s.tickSubItems) {
			for (let i = index + 1; i < descendantsEnd(items, index); i++) {
				items[i].checked = items[index].checked;
				items[i].mark = items[index].checked ? (items[i].mark !== " " ? items[i].mark : "x") : " ";
			}
		}
		const top = s.tickSubItems && !items[index].checked ? untickParents(items, index) : index;
		const placed = plugin.formerPlace(fileOf(tr.startState)?.path, items, top);
		if (placed !== items) {
			const change = listChange(doc, block, placed, unit, tr.newSelection);
			return change ? [tr, { ...change, sequential: true }] : tr;
		}
		const changes = items.filter((item, i) => item.mark !== block.items[i].mark).map(item => {
			const from = doc.line(item.line).from + item.indent.length + 3;
			return { from, to: from + 1, insert: item.mark };
		});
		return changes.length ? [tr, { changes, sequential: true }] : tr;
	});

	// Measure, per indent level, where item text starts (H) and where the spacer
	// of extra lines starts, and set CSS variables on the editor:
	// --fkm-hang-N (padding / hanging indent) and --fkm-spacer-N (spacer width).
	// Only item lines are used to measure H, and a spacer's start doesn't depend on
	// its own width, so nothing can drift. Items under the cursor or selection are
	// skipped (Obsidian shows their raw "- [ ]" then), so nothing jumps.
	const hangMeasure = ViewPlugin.fromClass(class {
		constructor(view) {
			this.values = {};
			this.measure(view);
			// Obsidian finishes drawing checkboxes a little later; measure again then.
			this.timers = [250, 1000].map(ms => setTimeout(() => this.measure(view), ms));
		}
		update(update) {
			if (update.docChanged || update.selectionSet
				|| update.transactions.some(tr => tr.effects.some(e => e.is(refreshEffect)))) {
				this.measure(update.view);
			} else if (update.viewportChanged || update.geometryChanged) this.measureNew(update.view);
			// A note loaded (the pop-up's editors load note after note): Obsidian draws its lists a
			// little later, so measure again then, as when the editor was made.
			const loaded = tr => {
				let whole = false;
				tr.changes.iterChangedRanges((fromA, toA) => {
					if (fromA === 0 && toA === tr.startState.doc.length) whole = true;
				});
				return whole;
			};
			if (update.docChanged && update.transactions.some(loaded)) this.measureSoon(update.view);
		}
		measureSoon(view) {
			this.timers.forEach(clearTimeout);
			this.timers = [250, 1000].map(ms => setTimeout(() => this.measure(view), ms));
		}
		destroy() {
			this.timers.forEach(clearTimeout);
		}
		// Scrolling (a long note is measured on and on then, and drawn late for it): only if a
		// level comes into sight that has no measures yet, or the note's width or text size changed.
		measureNew(view) {
			view.requestMeasure({
				key: this.values,
				read: v => {
					if (!v.contentDOM.offsetWidth) return false;
					const line = v.contentDOM.querySelector(".cm-line.fkm-task");
					const made = line ? `${v.contentDOM.offsetWidth} ${getComputedStyle(line).fontSize}` : this.made;
					const known = made === this.made;
					this.made = made;
					if (!known) return true;
					for (let depth = 0; depth <= MAX_STYLED_DEPTH; depth++) {
						const old = this.values[depth];
						if (!old && v.contentDOM.querySelector(`.cm-line.fkm-task.fkm-depth-${depth}`)) return true;
						if ((old?.spacer ?? null) === null && v.contentDOM.querySelector(`.fkm-extra-spacer.fkm-depth-${depth}`)) return true;
					}
					return false;
				},
				write: (needed, v) => {
					if (needed) this.measure(v);
				},
			});
		}
		measure(view) {
			view.requestMeasure({
				key: this,
				read: v => this.read(v),
				write: ({ gripShift, gripWidth, gripDrop = null, space, ...found }, v) => {
					if (space && space !== this.space) {
						this.space = space;
						v.dom.style.setProperty("--fkm-space", `${space}px`);
					}
					if (gripShift !== null && gripShift !== this.gripShift) {
						this.gripShift = gripShift;
						v.dom.style.setProperty("--fkm-grip-shift", `${gripShift}px`);
					}
					if (gripDrop !== null && gripDrop !== this.gripDrop) {
						this.gripDrop = gripDrop;
						v.dom.style.setProperty("--fkm-grip-drop", `${gripDrop}px`);
					}
					if (gripWidth !== null && gripWidth !== this.gripWidth) {
						this.gripWidth = gripWidth;
						v.dom.style.setProperty("--fkm-grip-width", `${gripWidth}px`);
					}
					for (const [depth, { hang, spacer }] of Object.entries(found)) {
						const old = this.values[depth] ?? {};
						if (old.hang !== hang) v.dom.style.setProperty(`--fkm-hang-${depth}`, `${hang}px`);
						if (spacer !== null && old.spacer !== spacer) v.dom.style.setProperty(`--fkm-spacer-${depth}`, `${spacer}px`);
						this.values[depth] = { hang, spacer: spacer ?? old.spacer };
					}
				},
			});
		}
		read(v) {
			// Nothing to measure while the editor isn't drawn (the pop-up's editors wait out of
			// sight with their notes loaded): everything measures 0 there, and a 0 kept put the
			// wrapped lines at the edge once the note was shown. It measures again when shown.
			const area = v.contentDOM.getBoundingClientRect();
			if (!v.dom.isConnected || area.width < 1 || area.height < 1) return { gripShift: null, gripWidth: null, space: null };
			const unit = indentUnit(app);
			const doc = v.state.doc;
			const ranges = v.state.selection.ranges;
			// A space's width in the text (the one after each checkbox), for texts that start with spaces.
			const gap = v.contentDOM.querySelector(".cm-line.fkm-item .fkm-gap");
			const space = gap ? Math.round(gap.getBoundingClientRect().width * 100) / 100 || null : null;
			const touched = line => ranges.some(r => r.from <= line.to && r.to >= line.from);
			const live = livePreview(v.state); // (where the prefix is drawn all the same)
			const lineElAt = pos => {
				const at = v.domAtPos(pos);
				return (at.node.nodeType === 3 ? at.node.parentElement : at.node)?.closest?.(".cm-line") ?? null;
			};
			// x of the first visible letter at or after `pos`, relative to its line box
			const letterX = (pos, lineEl) => {
				const at = v.domAtPos(pos);
				let node = at.node;
				let offset = at.offset;
				const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
				if (node.nodeType !== 3) {
					const start = node.childNodes[offset] ?? null;
					walker.currentNode = start ?? lineEl;
					node = start?.nodeType === 3 ? start : walker.nextNode();
					offset = 0;
				}
				while (node) {
					const i = node.textContent.slice(offset).search(/\S/);
					if (i >= 0) {
						const range = document.createRange();
						range.setStart(node, offset + i);
						range.setEnd(node, offset + i + 1);
						return range.getBoundingClientRect().left - lineEl.getBoundingClientRect().left;
					}
					walker.currentNode = node;
					node = walker.nextNode();
					offset = 0;
				}
				return null;
			};
			const hangs = {};
			const spacerStarts = {};
			// Like Keep, the grip sits one indent step left of its checkbox, so a sub-item's
			// grip is right below its parent's checkbox. The grip is as wide as that step.
			let gripShift = null;
			let gripWidth = null;
			let gripDrop = null; // down to the middle of the checkbox (the line's middle is above it)
			const grip = v.contentDOM.querySelector(".fkm-grip");
			const line = grip?.closest(".cm-line");
			const box = line?.querySelector(".task-list-item-checkbox");
			if (grip && box) {
				const probe = line.querySelector(".fkm-step-probe")
					?? v.contentDOM.querySelector(".cm-line.fkm-task .cm-hmd-list-indent .cm-indent"); // Source mode
				const step = probe?.getBoundingClientRect().width || parseFloat(getComputedStyle(line).fontSize) * STEP_EM;
				gripWidth = Math.round(step - 4);
				const current = parseFloat(v.dom.style.getPropertyValue("--fkm-grip-shift")) || 0;
				const natural = grip.getBoundingClientRect().left - current;
				const boxRect = box.getBoundingClientRect();
				gripShift = Math.round(boxRect.left + boxRect.width / 2 - step - gripWidth / 2 - natural);
				const gripRect = grip.getBoundingClientRect();
				const drop = parseFloat(v.dom.style.getPropertyValue("--fkm-grip-drop")) || 0;
				gripDrop = Math.round((boxRect.top + boxRect.height / 2 - (gripRect.top + gripRect.height / 2 - drop)) * 2) / 2;
			}
			for (const block of findBlocks(doc, unit)) {
				// Only items drawn in the list: a ticked one out of sight (in the ticked section) has
				// no line of its own to measure - measured anyway, it set a wrong value for its level,
				// and the wrapped lines of the items shown went to the edge.
				const hidden = tickedLayout(block.items, settings()).hidden;
				block.items.forEach((item, index) => {
					if (hidden.has(index)) return;
					const depth = Math.min(item.depth, MAX_STYLED_DEPTH);
					const head = doc.line(item.line);
					if (head.to < v.viewport.from || head.from > v.viewport.to) return;
					// (The item with the cursor too, where the checkbox is drawn all the same: skipped,
					// a value measured before Obsidian had finished drawing stayed for its level.)
					if (hangs[depth] === undefined && (!touched(head) || live) && /^\S/.test(item.text)) {
						const headEl = lineElAt(head.from);
						const x = headEl && letterX(head.from + textOffset(head.text), headEl);
						if (typeof x === "number") hangs[depth] = Math.round(x * 100) / 100; // sub-pixel: the em-based measures give fractions
					}
					if (spacerStarts[depth] === undefined) {
						for (let k = 1; k <= item.extra.length; k++) {
							const lineEl = lineElAt(doc.line(item.line + k).from);
							const spacer = lineEl?.querySelector(".fkm-extra-spacer");
							if (!spacer) continue;
							spacerStarts[depth] = spacer.getBoundingClientRect().left - lineEl.getBoundingClientRect().left;
							break;
						}
					}
				});
			}
			const found = { gripShift, gripWidth, gripDrop, space };
			for (const [depth, hang] of Object.entries(hangs)) {
				const start = spacerStarts[depth];
				found[depth] = { hang, spacer: start === undefined ? null : Math.max(0, Math.round((hang - start) * 100) / 100) };
			}
			return found;
		}
	});

	// Tab indents an item once under the item above it, taking its sub-items
	// along; with two levels (like Keep) they all become sub-items. Also used for
	// Obsidian's "Indent list" command (the indent button of the phone toolbar).
	// Returns false outside checklists, where Obsidian's own indenting applies.
	const indentItem = view => {
		if (!enabledFor(view.state)) return false;
		const unit = indentUnit(app);
		const sel = view.state.selection;
		const doc = view.state.doc;
		const n = doc.lineAt(sel.main.head).number;
		const block = findBlock(doc, n, unit);
		if (!block) return false; // not a checklist: Obsidian's usual Tab
		if (sel.ranges.length > 1 || doc.lineAt(sel.main.from).number !== doc.lineAt(sel.main.to).number) {
			return settings().maxIndent > 0; // several lines: leave alone in two-level mode
		}
		const index = block.items.findIndex(item => item.line === n);
		if (index < 0) return true; // an extra line of an item
		plugin.shiftItem(view, n, 1);
		return true;
	};
	plugin.indentChecklistItem = indentItem;
	// Outdenting on an item's further line (its text's, not the item's, place) does nothing,
	// like indenting there: without its indentation, the line would fall out of the item.
	const onFurtherLine = view => {
		if (!enabledFor(view.state)) return false;
		const { doc, selection } = view.state;
		const n = doc.lineAt(selection.main.head).number;
		const block = selection.ranges.length === 1 && n === doc.lineAt(selection.main.anchor).number ? findBlock(doc, n, indentUnit(app)) : null;
		return !!block && !block.items.some(item => item.line === n);
	};
	plugin.onFurtherLine = onFurtherLine;
	const settledFirst = Prec.highest(EditorView.domEventHandlers({
		keydown: (event, view) => {
			endGlides(view);
			return false;
		},
		mousedown: (event, view) => {
			if (!event.target.closest?.("input, .fkm-delete, .fkm-grip")) endGlides(view); // (those are clicked where they're seen)
			return false;
		},
	}));

	const tabKey = Prec.highest(keymap.of([{ key: "Tab", run: indentItem }, { key: "Shift-Tab", run: onFurtherLine }]));

	// Undo, redo, pin and colour buttons in the note's top bar (also in pop-up editors).
	const headerButtons = ViewPlugin.fromClass(class {
		constructor(view) {
			const info = obsidian.editorInfoField ? view.state.field(obsidian.editorInfoField, false) : null;
			if (info instanceof obsidian.MarkdownView) plugin.addHeaderButtons(info);
		}
	});

	// Pasting several lines into a checklist item: each line becomes part of the
	// checklist the way Keep has it - plain lines are lines of the item (lined up with
	// its text), pasted items stay items (at this level, keeping their own levels below
	// it) - instead of keeping whatever indentation they had where they came from.
	const keepPaste = EditorView.domEventHandlers({
		paste(event, view) {
			if (!livePreview(view.state) || !enabledFor(view.state)) return false;
			const text = event.clipboardData?.getData("text/plain");
			if (!text || !/[\r\n]/.test(text.replace(/[\r\n]+$/, ""))) return false;
			const { state } = view;
			const unit = indentUnit(app);
			const sel = state.selection.main;
			const line = state.doc.lineAt(sel.from);
			const block = findBlock(state.doc, line.number, unit);
			const item = block ? [...block.items].reverse().find(i => i.line <= line.number) : null;
			if (!item) return false; // not in a checklist: Obsidian's usual paste
			const pad = depth => (unit.useTab ? "\t".repeat(depth) : " ".repeat(unit.tabSize * depth));
			const cap = plugin.depthCap(baseDepth(block.items));
			const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
			const tasks = lines.map(l => parseTask(l, unit));
			const taskDepths = tasks.filter(Boolean).map(t => t.depth);
			const top = taskDepths.length ? Math.min(...taskDepths) : 0;
			const before = line.number === item.line ? state.doc.sliceString(line.from, sel.from).replace(TASK_RE.test(line.text) ? /^[ \t]*[-*+] \[.\] ?/ : /^/, "") : "x";
			// At the start of an item's further line, pasted items begin right there: on a line of
			// their own, they'd leave an empty one behind (which ends the list, if it isn't indented).
			const onto = tasks[0] && line.number > item.line && state.selection.ranges.length === 1 && !state.doc.sliceString(line.from, sel.from).trim();
			let depth = item.depth; // the level of the item the next plain lines belong to
			const out = lines.map((l, i) => {
				const task = tasks[i];
				if (task) {
					const level = Math.min(item.depth + Math.max(0, task.depth - top), cap);
					if (i === 0 && !before.trim()) return task.text; // into the (empty) item at the cursor
					depth = level;
					return `${i === 0 && !onto ? "\n" : ""}${pad(level)}${task.bullet} [${task.mark}] ${task.text}`;
				}
				if (i === 0) return l.trim();
				return pad(depth + 1) + l.trim();
			});
			event.preventDefault();
			const insert = out.join("\n");
			view.dispatch(onto ? { changes: { from: line.from, to: sel.to, insert }, selection: { anchor: line.from + insert.length } } : state.replaceSelection(insert), { userEvent: "input.paste", scrollIntoView: true });
			return true;
		},
	});

	// Phones: swipe an item sideways, anywhere on it, to indent or outdent it, like
	// Keep. Not after a long press or while text is selected (that's selecting text),
	// and not up or down (scrolling).
	const swipeIndent = ViewPlugin.fromClass(class {
		constructor(view) {
			this.dom = view.contentDOM;
			this.start = null;
			if (!obsidian.Platform.isMobile) return;
			const stop = event => {
				if (event.cancelable) event.preventDefault();
				event.stopPropagation(); // nor does Obsidian open its sidebar
			};
			this.onStart = event => {
				this.start = null;
				if (event.touches.length !== 1 || !livePreview(view.state) || !enabledFor(view.state)) return;
				// Selecting text (or moving a selection's handles) moves sideways too.
				if (!view.state.selection.main.empty || !(window.getSelection()?.isCollapsed ?? true)) return;
				const line = event.target.closest?.(".cm-line.fkm-task, .cm-line.fkm-extra");
				if (!line || event.target.closest(".fkm-grip, input, a")) return;
				const touch = event.touches[0];
				this.start = { x: touch.clientX, y: touch.clientY, time: Date.now(), lineNo: view.state.doc.lineAt(view.posAtDOM(line)).number, sideways: false, done: false };
			};
			this.onMove = event => {
				const start = this.start;
				if (!start) return;
				const touch = event.touches[0];
				const dx = touch.clientX - start.x;
				const dy = touch.clientY - start.y;
				if (!start.done && (!view.state.selection.main.empty || !(window.getSelection()?.isCollapsed ?? true))) {
					this.start = null; // selecting text after all
					return;
				}
				if (!start.sideways) {
					if (Math.hypot(dx, dy) < 10) return;
					if (Date.now() - start.time > 450 || Math.abs(dy) > Math.abs(dx)) {
						this.start = null; // a selection or a scroll
						return;
					}
					start.sideways = true;
				}
				stop(event);
				if (start.done || Math.abs(dx) < 36) return;
				start.done = true;
				plugin.shiftItem(view, start.lineNo, dx > 0 ? 1 : -1);
			};
			this.onEnd = event => {
				if (this.start?.sideways) stop(event); // no tap: no keyboard
				this.start = null;
			};
			this.dom.addEventListener("touchstart", this.onStart, { passive: true });
			this.dom.addEventListener("touchmove", this.onMove, { passive: false });
			this.dom.addEventListener("touchend", this.onEnd, { passive: false });
			this.dom.addEventListener("touchcancel", this.onEnd, { passive: false });
		}
		destroy() {
			if (!this.onStart) return;
			this.dom.removeEventListener("touchstart", this.onStart);
			this.dom.removeEventListener("touchmove", this.onMove);
			this.dom.removeEventListener("touchend", this.onEnd);
			this.dom.removeEventListener("touchcancel", this.onEnd);
		}
	});

	// The selection recorder (command "Record selections"): every selection change, with
	// where it came from and what the plugin's rules made of it.
	const recordSelections = EditorView.updateListener.of(update => {
		if (!plugin.selectionLog || !update.transactions.length) return;
		const doc = update.state.doc;
		const where = pos => {
			const line = doc.lineAt(Math.min(pos, doc.length));
			return `${line.number}:${pos - line.from}`;
		};
		const range = sel => `${where(sel.anchor)}-${where(sel.head)}`;
		for (const tr of update.transactions) {
			if (!tr.selection && !tr.docChanged) continue;
			plugin.logSelection("tx", {
				event: tr.annotation(Transaction.userEvent) ?? null,
				from: range(tr.startState.selection.main),
				to: range(tr.state.selection.main),
				asked: tr.selection ? range(tr.selection.main) : null,
				doc: tr.docChanged,
				len: doc.length,
			});
		}
	});

	// A tap or click on the piece in front of an item's text (its indentation, the gap
	// next to the checkbox) puts the cursor at the start of the item's text, like in Keep.
	// Taps on the text or the rest of the line are the phone's own (cursor, Paste menu).
	const cursorToItem = (view, el) => {
		const line = view.state.doc.lineAt(view.posAtDOM(el));
		const at = textStart(view.state.doc, line) ?? line.to;
		view.focus();
		view.dispatch({ selection: { anchor: at }, userEvent: "select.pointer" });
	};
	const noText = target => {
		// Not the grip, the checkbox itself or the x (the gap next to the checkbox is fine).
		if (target.closest?.(".fkm-grip, input, .fkm-delete")) return null;
		const line = target.closest?.(".cm-line.fkm-item, .cm-line.fkm-extra");
		if (!line) return null;
		return target.closest(".fkm-prefix, .fkm-extra-spacer") ? line : null;
	};
	// On the editor's element itself: the editor doesn't pass on events from its non-text
	// pieces (the prefix, the spacer).
	const tapToItem = ViewPlugin.fromClass(class {
		constructor(view) {
			this.dom = view.contentDOM;
			let tap = null;
			this.onTouchStart = event => {
				const t = event.touches[0];
				tap = event.touches.length === 1 ? { x: t.clientX, y: t.clientY, time: Date.now(), line: noText(event.target) } : null;
			};
			this.onTouchEnd = event => {
				const start = tap;
				tap = null;
				if (!start?.line || !livePreview(view.state) || !enabledFor(view.state)) return;
				const t = event.changedTouches[0];
				if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10 || Date.now() - start.time > 500) return;
				if (event.cancelable) event.preventDefault(); // no click, no cursor from the phone itself
				cursorToItem(view, start.line);
			};
			this.onMouseDown = event => {
				if (event.button !== 0 || !livePreview(view.state) || !enabledFor(view.state)) return;
				const line = noText(event.target);
				if (!line) return;
				event.preventDefault();
				cursorToItem(view, line);
			};
			this.dom.addEventListener("touchstart", this.onTouchStart, { passive: true });
			this.dom.addEventListener("touchend", this.onTouchEnd, { passive: false });
			this.dom.addEventListener("mousedown", this.onMouseDown);
		}
		destroy() {
			this.dom.removeEventListener("touchstart", this.onTouchStart);
			this.dom.removeEventListener("touchend", this.onTouchEnd);
			this.dom.removeEventListener("mousedown", this.onMouseDown);
		}
	});

	// A line break typed (Enter, Return, pasted...) into a line, on a phone: the whole line is
	// written anew (the same text). For 0.7 s after a tap, Obsidian's phone app only shifts what
	// it draws in place of "[ ]", links, "**"... along with a change: a line break that came into
	// one of them broke the whole editor down (as in listChange). Rewritten, the line is drawn
	// anew. (Highest: it runs after every other filter.)
	const wholeLineBreaks = Prec.highest(EditorState.transactionFilter.of(tr => {
		if (!obsidian.Platform.isMobile || !tr.docChanged || !tr.isUserEvent("input")) return tr;
		const doc = tr.startState.doc;
		const ranges = [];
		let inLine = false;
		tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			const from = doc.lineAt(fromA).from;
			const to = doc.lineAt(toA).to;
			if ((from < fromA || to > toA) && inserted.toString().includes("\n")) inLine = true;
			const last = ranges[ranges.length - 1];
			if (last && from <= last.to) last.to = Math.max(last.to, to);
			else ranges.push({ from, to });
		});
		if (!inLine) return tr;
		const changes = ranges.map(({ from, to }) => ({ from, to, insert: tr.newDoc.sliceString(tr.changes.mapPos(from, -1), tr.changes.mapPos(to, 1)) }));
		return {
			changes,
			selection: tr.newSelection,
			effects: tr.effects,
			scrollIntoView: tr.scrollIntoView,
			annotations: tr.annotations ?? [Transaction.userEvent.of(tr.annotation(Transaction.userEvent))],
		};
	}));

	return [settledFirst, wholeLineBreaks, decorations, currentItem, notePlaceholder, linkTitles, cursorAfterHistory, keepPropertiesClosed, keepCursorOut, keepPropertiesFirst, keepTicked, keepPrefixWhole, keepLineBreaks, selectAllInItem, tapToItem, keepKeys, keepPaste, keepTickedCut, keepTickedInput, tickAlong, newItemHere, keepItemLines, sectionsFollow, hangMeasure, tabKey, headerButtons, swipeIndent, recordSelections];
}

// ----- settings tab -------------------------------------------------------------------------

class FullKeepModeSettingTab extends obsidian.PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const toggle = (name, desc, key) => new obsidian.Setting(containerEl).setName(name).setDesc(desc)
			.addToggle(t => t.setValue(this.plugin.settings[key]).onChange(async value => {
				this.plugin.settings[key] = value;
				await this.plugin.saveSettings();
			}));

		new obsidian.Setting(containerEl)
			.setName("Enjoying Full Keep Mode?")
			.setDesc("A star on GitHub or a coffee is a quick way to say thanks, and it keeps me improving the plugin.")
			.addButton(b => b.setButtonText("Star on GitHub").onClick(() => window.open(REPO_URL)))
			.addButton(b => b.setButtonText("Buy me a coffee").onClick(() => window.open(KOFI_URL)));

		containerEl.createEl("h3", { text: "Notes and board" });
		new obsidian.Setting(containerEl)
			.setName("Keep board")
			.setDesc("Run the command \"Create a Keep board\" to get a board of all notes (and an Archive view of it).")
			.addButton(b => b.setButtonText("Create a Keep board").onClick(() => void this.plugin.createBoard()));
		new obsidian.Setting(containerEl)
			.setName("Import from Google Keep")
			.setDesc("Bring your notes over from Keep: from the Full Keep Mode export (everything, including the order of your notes and checklist sub-items) or from Google Takeout.")
			.addButton(b => b.setButtonText("Import…").onClick(() => new ImportModal(this.plugin).open()));
		toggle("Hide properties", "Like Keep, notes don't show their properties above the text. (They stay in the note; see them in Obsidian's \"File properties\" side panel.)", "hideProperties");
		toggle("Keep titles", `Imported notes show their Keep title (property "${TITLE_PROPERTY}"), also where the file name can't hold it, like "Sept/Oct 2026". Editing the title renames the note too.`, "keepTitles");
		toggle("Labels and edit date below the note", "Like Keep: the note's tags as labels, and when it was last edited (hover for when it was created).", "noteFooter");
		toggle("Pin button", "A pin in each note's top bar. Pinned notes are shown first on the board.", "pinButton");
		toggle("Colour button", "A palette in each note's top bar to give the note a colour.", "colorButton");
		toggle("Archive button", `A button in each note's top bar that archives the note (property "${ARCHIVE_PROPERTY}"), with Undo. The board hides archived notes; they are in its Archive view.`, "archiveButton");
		toggle("Reminders", `A bell in each note's top bar to set a reminder (property "${REMINDER_PROPERTY}"). When it is due, a notice pops up while Obsidian is open; reminders missed while it was closed are shown when it opens.`, "reminders");
		toggle("Board as home screen", "Open the board when Obsidian starts, like Keep. On phones, an empty tab shows the board too.", "boardAsHome");
		toggle("Search bar", "Always shown at the top of the board, like Keep's. Finds notes by title, label and text.", "searchBar");
		toggle("Labels side menu", "Notes, Reminders, your labels and Archive in the left sidebar, like Keep's menu. Click one to show it on the board.", "labelsSidebar");
		toggle("\"Take a note…\" bar", "On the board: opens a new note in the pop-up. A new note closed without any text is thrown away, like in Keep.", "takeANote");
		toggle("Drag cards", "Drag cards on the board to reorder them. On a phone: hold a card, then drag it.", "dragCards");

		containerEl.createEl("h3", { text: "Checklists" });
		toggle("Move ticked items down", "Ticked items show below a \"ticked items\" divider. The note keeps every item in its place, so unticking one puts it back exactly where it was, like Keep.", "sinkTicked");
		toggle("Ticked sub-items under a ghost parent", "A ticked sub-item of an unticked item is shown in the ticked section, under a faded copy of its parent. The note keeps it under the parent.", "ghostParents");
		toggle("Tick sub-items along", "Ticking or unticking an item does the same to its sub-items, and unticking a sub-item unticks the items it's under.", "tickSubItems");
		toggle("Drag handles", "A grip in front of each item: drag it up or down to move the item, sideways to indent or outdent it. Works with mouse and touch.", "dragHandles");
		new obsidian.Setting(containerEl)
			.setName("Indent levels")
			.setDesc("How far items can be indented by dragging or Tab.")
			.addDropdown(d => d
				.addOption("1", "Two levels, like Google Keep")
				.addOption("2", "Three levels")
				.addOption("0", "Unlimited")
				.setValue(String(this.plugin.settings.maxIndent))
				.onChange(async value => {
					this.plugin.settings.maxIndent = Number(value);
					await this.plugin.saveSettings();
				}));
		toggle("Line up multi-line items", "Extra lines of an item (Shift+Enter) and wrapped lines start exactly under the item's text.", "alignExtraLines");
		toggle("Undo and redo buttons", "Buttons in the note's top bar.", "undoButtons");

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: `A note can opt out of the checklist features with the property "${OPT_OUT_PROPERTY}: false". `
				+ "Tip: turn off Settings → Editor → \"Fold indent\" if you don't want items to be collapsible, like in Keep. "
				+ "Changes to the top-bar buttons apply to notes opened afterwards.",
		});
	}
}

// ----- the plugin ---------------------------------------------------------------------------

module.exports = class FullKeepModePlugin extends obsidian.Plugin {
	async onload() {
		await this.loadSettings();
		this.loadUses();
		this.headerButtons = new Set();
		this.pinButtons = new Map(); // MarkdownView -> its pin button
		this.archiveButtons = new Map();
		this.reminderButtons = new Map();
		this.footerViews = new Set();
		this.applyBodyClasses();
		this.boardListeners = []; // functions that remove the board listeners
		this.boards = new Set(); // the open boards (KeepBoardView)
		this.boardFilter = { text: "", tag: null, reminders: false, matches: null };
		this.registerEditorExtension(checklistExtension(this));
		this.watchTitles();
		this.watchRenames();
		// A tab, and the window's title, name a note by its title too (see setTitle).
		const markdownProto = obsidian.MarkdownView.prototype;
		const hadOwn = Object.prototype.hasOwnProperty.call(markdownProto, "getDisplayText");
		const inherited = markdownProto.getDisplayText;
		const self = this;
		markdownProto.getDisplayText = function () {
			const file = this.file;
			const title = file instanceof obsidian.TFile && self._loaded && self.settings.keepTitles ? self.titleOf(file) : "";
			return title || inherited.call(this);
		};
		this.register(() => {
			if (hadOwn) markdownProto.getDisplayText = inherited;
			else delete markdownProto.getDisplayText;
			this.app.workspace.iterateAllLeaves(leaf => leaf.updateHeader?.());
		});
		this.app.workspace.onLayoutReady(() => this.app.workspace.iterateAllLeaves(leaf => leaf.updateHeader?.()));
		// Links in reading view show their notes' titles too (see linkTitle).
		this.registerMarkdownPostProcessor((el, ctx) => {
			for (const a of el.querySelectorAll("a.internal-link")) {
				const href = a.getAttribute("data-href");
				if (!href || a.textContent !== href) continue; // (a link with words of its own)
				const title = this.linkTitle(href, ctx.sourcePath);
				if (title) a.textContent = title;
			}
		});
		this.addSettingTab(new FullKeepModeSettingTab(this.app, this));

		this.addCommand({
			id: "record-selections",
			name: "Record selections (for a bug report)",
			callback: () => void this.toggleSelectionLog(),
		});
		this.addCommand({
			id: "take-a-note",
			name: "Take a note",
			callback: () => this.newNote(),
		});
		this.addCommand({
			id: "new-list",
			name: "Take a note as a checklist",
			callback: () => this.newNote({ list: true }),
		});
		this.addCommand({
			id: "labels",
			name: "Labels of this note",
			checkCallback: checking => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) new LabelModal(this, file).open();
				return true;
			},
		});
		this.addCommand({
			id: "toggle-checkboxes",
			name: "Show or hide checkboxes in this note",
			checkCallback: checking => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) void this.setCheckboxes(file, !this.hasCheckboxes(file));
				return true;
			},
		});
		this.addCommand({
			id: "open-labels",
			name: "Open the labels side menu",
			callback: () => void this.openLabelsView(),
		});
		this.addCommand({
			id: "import-keep",
			name: "Import from Google Keep",
			callback: () => new ImportModal(this).open(),
		});
		this.addCommand({
			id: "create-board",
			name: "Create a Keep board",
			callback: () => this.createBoard(),
		});

		// Obsidian's "Indent list" command (also the indent button of the phone toolbar)
		// follows Keep's rules in checklists, like Tab does.
		const indentCommand = this.app.commands?.commands?.["editor:indent-list"];
		if (indentCommand?.editorCallback) {
			const original = indentCommand.editorCallback;
			indentCommand.editorCallback = (editor, ctx) => {
				const cm = editor?.cm;
				if (cm && this.indentChecklistItem?.(cm)) return;
				return original.call(indentCommand, editor, ctx);
			};
			this.register(() => { indentCommand.editorCallback = original; });
		}
		const outdentCommand = this.app.commands?.commands?.["editor:unindent-list"];
		if (outdentCommand?.editorCallback) {
			const original = outdentCommand.editorCallback;
			outdentCommand.editorCallback = (editor, ctx) => {
				if (editor?.cm && this.onFurtherLine?.(editor.cm)) return;
				return original.call(outdentCommand, editor, ctx);
			};
			this.register(() => { outdentCommand.editorCallback = original; });
		}

		// Links in a pop-up's note open in the pop-up (see NoteModal.openLink), not in the tab
		// behind it. With Ctrl/Cmd (or the middle button), like in Keep's website: a new tab
		// with the board and the linked note open over it.
		const workspace = this.app.workspace;
		const openLinkText = workspace.openLinkText;
		const plugin = this;
		const openInPopup = function (linktext, sourcePath, newLeaf, state) {
			const popups = [...(plugin.openNotes ?? [])].filter(m => !m.containerEl.hasClass("fkm-hidden") && m.containerEl.isConnected);
			// The second click of a double click: the pop-up is on its way already - or there, so that
			// this note isn't the one it shows any more, and the link would open in the tab behind it.
			const again = ({ followed: f }) => f && f.linktext === linktext && f.sourcePath === sourcePath && Date.now() - f.at < 700;
			if (!newLeaf && popups.some(again)) return Promise.resolve();
			const popup = popups.find(m => m.leaf?.view?.file?.path === sourcePath);
			if (popup && !newLeaf) popup.followed = { linktext, sourcePath, at: Date.now() };
			// A link to a note Obsidian can't find by its link (see noteForLink): that note, not a
			// new empty one.
			const meant = plugin.noteForLink(linktext, sourcePath);
			if (popup && !newLeaf) return meant ? popup.openNote(meant) : popup.openLink(linktext, sourcePath, state);
			const target = meant ?? (popup && plugin.app.metadataCache.getFirstLinkpathDest(obsidian.getLinkpath(linktext), sourcePath));
			if (popup && target instanceof obsidian.TFile && target.extension === "md") {
				return plugin.openOnNewBoard(target, newLeaf === true ? "tab" : newLeaf, popup.boardLeaf);
			}
			if (meant) return workspace.getLeaf(newLeaf).openFile(meant, state);
			return openLinkText.apply(this, arguments);
		};
		workspace.openLinkText = openInPopup;
		this.register(() => {
			if (workspace.openLinkText === openInPopup) workspace.openLinkText = openLinkText;
		});

		// Obsidian 1.16's native interface on iPhones puts its button for the right sidebar at the
		// top right even where there's no title bar: on a board, right over Keep's search bar.
		const native = this.app.nativeChrome;
		if (typeof native?.getViewActions === "function" && typeof native.getHeaderView === "function") {
			const getViewActions = native.getViewActions;
			const viewActions = function (openSidebar) {
				const group = getViewActions.apply(this, arguments);
				const bar = openSidebar ? null : native.getHeaderView()?.headerEl;
				return group && bar?.closest(".fkm-has-board-bar") ? { ...group, hidden: true } : group;
			};
			native.getViewActions = viewActions;
			this.register(() => {
				if (native.getViewActions === viewActions) delete native.getViewActions; // (its class has it)
				native.requestPost?.();
			});
		}

		// Keep's side menu, and its entries in the note's "⋮" menu.
		this.registerView(LABELS_VIEW, leaf => new LabelsView(leaf, this));
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source) => {
			if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
			menu.addItem(item => item.setTitle("Labels").setIcon("tag").setSection("action")
				.onClick(() => new LabelModal(this, file).open()));
			// The open note's "⋮" (and its tab's menu) has no "Make a copy" of Obsidian's own (the
			// file list's menu has).
			if (source === "more-options" || source === "tab-header") {
				menu.addItem(item => item.setTitle("Make a copy").setIcon("copy").setSection("action").onClick(() => void this.copyNote(file)));
			}
			const has = this.hasCheckboxes(file);
			menu.addItem(item => item.setTitle(has ? "Hide checkboxes" : "Show checkboxes").setIcon("square-check-big").setSection("action")
				.onClick(() => void this.setCheckboxes(file, !has)));
			this.addDeleteTicked(menu, file, "action");
			menu.addItem(item => item.setTitle(this.selectionLog ? "Stop recording selections" : "Record selections (for a bug report)")
				.setIcon(this.selectionLog ? "square" : "circle-dot").setSection("action")
				.onClick(() => void this.toggleSelectionLog()));
		}));
		// The last touch, click, key or scroll (notes are preloaded only in the pauses).
		const input = () => { this.lastInput = Date.now(); };
		for (const type of ["pointerdown", "touchstart", "keydown", "input", "wheel", "scroll"]) {
			this.registerDomEvent(document, type, input, { capture: true, passive: true });
		}
		const starting = !this.app.workspace.layoutReady; // Obsidian itself, not only the plugin
		this.app.workspace.onLayoutReady(() => {
			if (!this._loaded) return; // turned off (reloaded or updated) in the meantime
			this.labelsSidebarShown = this.settings.labelsSidebar;
			if (this.settings.labelsSidebar) void this.openLabelsView(false);
			// The board as the home screen, like Keep: at start, and on phones instead of
			// an empty "New tab" (e.g. after closing the board by accident).
			if (this.settings.boardAsHome) void this.showBoardHome(true, null, starting);
			this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
				if (this.settings.boardAsHome && obsidian.Platform.isPhone && leaf?.view?.getViewType?.() === "empty") {
					void this.showBoardHome(false, leaf);
				}
				if (this.boardOf(leaf)) this.preloadSoon(); // back on the board
			}));
		});
		const relabel = obsidian.debounce(() => this.labelsView()?.render(), 1000, true);
		this.registerEvent(this.app.metadataCache.on("changed", () => relabel()));
		const pinIcon = d => `<path transform="scale(4.1667)" fill="currentColor" stroke="none" fill-rule="evenodd" d="${d}"/>`;
		obsidian.addIcon(PIN_ICON, pinIcon(PIN_SHAPE + PIN_HOLE));
		obsidian.addIcon(PINNED_ICON, pinIcon(PIN_SHAPE));

		// Keep the top-bar icons in step when a note is changed elsewhere (e.g. on the board).
		this.registerEvent(this.app.metadataCache.on("changed", file => {
			this.renderButtons(file);
			if ([...(this.openNotes ?? [])].some(m => m.file === file)) this.preloadSoon(); // (maybe a new link)
		}));
		this.registerEvent(this.app.workspace.on("file-open", () => {
			this.renderButtons();
			// Obsidian is still setting up the opened note: once more when it's done.
			setTimeout(() => this.renderButtons(), 300);
		}));
		// A note with a Keep title renamed elsewhere (file list, Obsidian's title): the title follows.
		// Not when the new name is still the title's own file name - the same words, only spaces
		// or characters a file name can't hold differ ("11:59" in the title, "11 59" in the
		// name), or it's a long title cut: a title has characters a name can't, and must not
		// lose them.
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			if (!(file instanceof obsidian.TFile) || file.extension !== "md" || this.renamingForTitle === file.path) return;
			const oldName = oldPath.split("/").pop().replace(/\.md$/, "");
			if (oldName === file.basename) return; // only moved to another folder
			// Obsidian's cache of the note's properties can still be under the old path while
			// "rename" runs (sometimes, e.g. after a restart): then read it there.
			const cache = this.app.metadataCache.getFileCache(file) ?? this.app.metadataCache.getCache(oldPath);
			const title = cache?.frontmatter?.[TITLE_PROPERTY];
			if (typeof title === "string" && !this.nameSays(file.basename, title)) {
				void this.editProperties(file, fm => {
					fm[TITLE_PROPERTY] = file.basename;
				});
			}
		}));

		// Reminders: check now (catching up on missed ones) and every 20 seconds.
		this.app.workspace.onLayoutReady(() => {
			if (!this._loaded) return; // turned off (reloaded or updated) in the meantime
			void this.checkReminders(true);
			this.registerInterval(window.setInterval(() => void this.checkReminders(), 20000));
		});

		// Once, a week after importing from Keep or after two weeks of use (a minute after
		// start): ask for a star on GitHub.
		this.app.workspace.onLayoutReady(() => {
			if (!this._loaded) return;
			const timer = window.setTimeout(() => void this.maybeAskForStar(), 60000);
			this.register(() => window.clearTimeout(timer));
		});

		// The board: a view type for .base files (Obsidian 1.10 and later).
		if (typeof this.registerBasesView === "function") {
			this.registerBasesView(BOARD_VIEW, {
				name: "Keep board",
				icon: "layout-dashboard",
				factory: (controller, containerEl) => new KeepBoardView(controller, containerEl, this),
				options: () => [],
			});
			// Boards still drawn by an earlier copy of the plugin (after an update or a
			// reload): draw them again with this one.
			this.app.workspace.onLayoutReady(() => {
				if (!this._loaded) return; // turned off (reloaded or updated) in the meantime
				for (const leaf of this.app.workspace.getLeavesOfType("bases")) {
					const view = leaf.view?.controller?.view;
					if (view?.type === BOARD_VIEW && !(view instanceof KeepBoardView)) void leaf.rebuildView?.();
				}
			});
		}
	}

	onunload() {
		this.headerButtons.forEach(button => button.remove());
		this.headerButtons.clear();
		this.pinButtons.clear();
		this.archiveButtons.clear();
		this.reminderButtons.clear();
		this.footerViews.clear();
		// Open notes get their buttons again when the plugin is turned back on.
		this.app.workspace.iterateAllLeaves(leaf => {
			if (leaf.view?.fullKeepModeButtons === this) delete leaf.view.fullKeepModeButtons;
		});
		document.body.removeClass("fkm-hide-properties", "fkm-keep", "fkm-ios");
		window.clearTimeout(this.preloadTimer);
		this.popupPool?.forEach(entry => entry.leaf.detach());
		this.popupPool = [];
		this.popupHolder?.remove();
		document.querySelectorAll(".fkm-note-footer, .fkm-bottom-bar, .fkm-title").forEach(el => el.remove());
		document.querySelectorAll(".fkm-has-title").forEach(el => el.removeClass("fkm-has-title"));
		document.querySelectorAll(".fkm-titled").forEach(el => el.removeClass("fkm-titled"));
		document.querySelectorAll(".fkm-note-colored").forEach(el => {
			el.removeClass("fkm-note-colored");
			for (const c of COLORS) if (c.id) el.removeClass(`fkm-color-${c.id}`);
		});
		document.querySelectorAll(".fkm-has-footer").forEach(el => el.removeClass("fkm-has-footer"));
		document.querySelectorAll(".fkm-board-leaf").forEach(el => el.removeClass("fkm-board-leaf", "fkm-has-board-bar"));
		document.querySelectorAll(".fkm-take-note, .fkm-drag-ghost, .fkm-lines-picture").forEach(el => el.remove());
		this.boardListeners.forEach(remove => remove());
		this.boardListeners = [];
		this.selectionLogOff?.();
		this.selectionLog = null;
	}

	async loadSettings() {
		const data = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		this.settings.firedReminders = Object.assign({}, data?.firedReminders);
		// No longer used (2.2.0-2.4.4: calendar and Apple Shortcuts reminders).
		for (const key of ["calendarReminders", "shortcutReminders", "shortcutName"]) delete this.settings[key];
		// Settings that belong to one device (they'd travel to the others with the
		// synced data.json and switch them there too).
		for (const key of DEVICE_SETTINGS) {
			const local = this.app.loadLocalStorage?.(`full-keep-mode-${key}`);
			this.settings[key] = local === null || local === undefined ? DEFAULT_SETTINGS[key] : local === "true";
		}
	}

	// The settings shared by all devices (data.json, synced); device settings stay local.
	async saveSharedSettings() {
		const shared = { ...this.settings };
		for (const key of DEVICE_SETTINGS) {
			delete shared[key];
			this.app.saveLocalStorage?.(`full-keep-mode-${key}`, String(this.settings[key]));
		}
		await this.saveData(shared);
	}

	async saveSettings() {
		await this.saveSharedSettings();
		this.applySettings();
	}

	// The settings changed on another device and came in with sync (data.json changed):
	// use them here too. Without this the old ones stayed until a restart, and the next
	// save here (e.g. of a ticked item's place) wrote them back over the new ones.
	async onExternalSettingsChange() {
		await this.loadSettings();
		this.applySettings();
	}

	applySettings() {
		this.applyBodyClasses();
		this.renderButtons();
		this.refreshEditors();
		this.labelsView()?.render();
		// The side menu opens or closes when its setting changes (not only at start).
		if (this.app.workspace.layoutReady && this.settings.labelsSidebar !== this.labelsSidebarShown) {
			this.labelsSidebarShown = this.settings.labelsSidebar;
			if (this.settings.labelsSidebar) void this.openLabelsView(false);
			else this.app.workspace.detachLeavesOfType(LABELS_VIEW);
		}
	}

	// Redraw all open editors after a settings change.
	refreshEditors() {
		const leaves = [];
		this.app.workspace.iterateAllLeaves(leaf => { leaves.push(leaf); });
		for (const entry of this.popupPool ?? []) if (!leaves.includes(entry.leaf)) leaves.push(entry.leaf); // (the pop-up's too)
		for (const leaf of leaves) {
			const cm = leaf.view instanceof obsidian.MarkdownView ? leaf.view.editor?.cm : null;
			cm?.dispatch({ effects: refreshEffect.of(null) });
		}
	}

	// Deepest level an item may have, given its list's top level and the item above it.
	maxDepth(base, prev) {
		if (!prev) return base;
		return Math.min(prev.depth + 1, this.depthCap(base));
	}

	depthCap(base) {
		return this.settings.maxIndent > 0 ? base + this.settings.maxIndent : Infinity;
	}

	// Buttons in a note's top bar: undo, redo, pin, colour (like Keep's note editor).
	addHeaderButtons(view) {
		// Once per view and plugin instance (a reloaded plugin adds its buttons again);
		// never for an instance that has been unloaded.
		if (view.fullKeepModeButtons === this || !this._loaded) return;
		view.fullKeepModeButtons = this;
		const s = this.settings;
		const added = [];
		this.footerViews.add(view);
		setTimeout(() => this.renderButtons(view.file), 0);
		setTimeout(() => this.renderButtons(view.file), 300);
		// addAction puts each new button in front, so add them right to left:
		// undo, redo, pin, reminder, colour, archive.
		if (s.archiveButton) {
			const archive = view.addAction("archive", "Archive", () => this.toggleArchive(view));
			archive.addClass("fkm-archive-button");
			this.archiveButtons.set(view, archive);
			this.renderArchive(view, archive);
			added.push(archive);
		}
		if (s.colorButton) {
			const color = view.addAction("palette", "Colour", event => this.showColorMenu(view, event));
			color.addClass("fkm-color-button");
			added.push(color);
		}
		if (s.reminders) {
			const bell = view.addAction("bell", "Remind me", () => {
				if (view.file) new ReminderModal(this, view.file).open();
			});
			bell.addClass("fkm-reminder-button");
			this.reminderButtons.set(view, bell);
			this.renderReminder(view, bell);
			added.push(bell);
		}
		if (s.pinButton) {
			const pin = view.addAction(PIN_ICON, "Pin", () => this.togglePin(view));
			pin.addClass("fkm-pin-button");
			this.pinButtons.set(view, pin);
			this.renderPin(view, pin);
			added.push(pin);
		}
		if (s.undoButtons) {
			const redo = view.addAction("redo-2", "Redo", () => view.editor?.redo());
			const undo = view.addAction("undo-2", "Undo", () => view.editor?.undo());
			redo.addClass("fkm-redo-button");
			undo.addClass("fkm-undo-button");
			added.push(redo, undo);
		}
		added.forEach(button => this.headerButtons.add(button));
		const bottom = this.addBottomBar(view);
		view.register(() => {
			bottom.remove();
			added.forEach(button => this.headerButtons.delete(button));
			this.pinButtons.delete(view);
			this.archiveButtons.delete(view);
			this.reminderButtons.delete(view);
			this.footerViews.delete(view);
			view.contentEl.querySelectorAll(".fkm-note-footer").forEach(el => el.remove());
			view.contentEl.querySelectorAll(".fkm-has-footer").forEach(el => el.removeClass("fkm-has-footer"));
			if (view.fullKeepModeButtons === this) delete view.fullKeepModeButtons;
		});
	}

	// Keep's bar at the bottom of a note on phones: "+" (checkboxes, image, recording),
	// colour, undo/redo and "⋮". Shown only in the pop-up on phones (styles.css),
	// where the top bar then keeps just pin, reminder and archive, like Keep.
	addBottomBar(view) {
		const s = this.settings;
		const bar = createDiv({ cls: "fkm-bottom-bar" });
		const button = (parent, icon, label, onClick) => {
			const el = parent.createSpan({ cls: "clickable-icon fkm-bottom-button", attr: { "aria-label": label } });
			obsidian.setIcon(el, icon);
			el.addEventListener("click", event => onClick(event));
			return el;
		};
		const left = bar.createDiv({ cls: "fkm-bottom-group" });
		button(left, "square-plus", "Add", event => this.showAddMenu(view, event));
		if (s.colorButton) button(left, "palette", "Colour", event => this.showColorMenu(view, event));
		const middle = bar.createDiv({ cls: "fkm-bottom-group fkm-bottom-middle" });
		if (s.undoButtons) {
			button(middle, "undo-2", "Undo", () => view.editor?.undo());
			button(middle, "redo-2", "Redo", () => view.editor?.redo());
		}
		const right = bar.createDiv({ cls: "fkm-bottom-group" });
		button(right, "more-vertical", "More", event => this.showNoteMenu(view, event));
		view.containerEl.appendChild(bar);
		// In the pop-up on phones: Keep's back arrow (top left) instead of the close button.
		setTimeout(() => {
			const modal = view.containerEl.closest(".modal");
			const close = obsidian.Platform.isPhone && modal?.querySelector(":scope > .modal-close-button, :scope > .modal-header-button");
			if (close && !close.hasClass("fkm-back-button")) {
				close.addClass("fkm-back-button");
				close.empty();
				obsidian.setIcon(close, "arrow-left");
			}
		}, 0);
		return bar;
	}

	// The command of another (core) plugin, run on this view's editor.
	runOn(view, id) {
		const command = this.app.commands?.commands?.[id];
		if (!command) return false;
		if (command.editorCallback && view.editor) command.editorCallback(view.editor, view);
		else if (command.editorCheckCallback && view.editor) command.editorCheckCallback(false, view.editor, view);
		else if (command.callback) command.callback();
		else if (command.checkCallback) command.checkCallback(false);
		return true;
	}

	showAddMenu(view, event) {
		const file = view.file;
		if (!file) return;
		const menu = new obsidian.Menu();
		const has = this.hasCheckboxes(file);
		menu.addItem(item => item.setTitle(has ? "Hide checkboxes" : "Show checkboxes").setIcon("square-check-big")
			.onClick(() => void this.setCheckboxes(file, !has)));
		if (this.app.commands?.commands?.["editor:attach-file"]) {
			menu.addItem(item => item.setTitle("Add image or file").setIcon("image").onClick(() => this.runOn(view, "editor:attach-file")));
		}
		if (this.app.commands?.commands?.["audio-recorder:start"]) {
			menu.addItem(item => item.setTitle("Recording").setIcon("mic").onClick(() => this.runOn(view, "audio-recorder:start")));
		}
		menu.showAtMouseEvent(event);
	}

	// Keep's actions on a note: one list for every menu that has them (a card's, the note's
	// "⋮" on phones, the open note's "⋮" on computers) - each menu had its own, and "Make a
	// copy" was only on phones. `view`: the note open (Delete closes its pop-up first).
	addNoteItems(menu, file, view = null) {
		menu.addItem(item => item.setTitle("Delete").setIcon("trash-2").setWarning(true).onClick(async () => {
			view?.containerEl.closest(".modal")?.querySelector(".fkm-back-button, .modal-close-button")?.click();
			await this.app.fileManager.trashFile(file);
			new obsidian.Notice("Note moved to the trash");
		}));
		menu.addItem(item => item.setTitle("Make a copy").setIcon("copy").onClick(() => void this.copyNote(file)));
		menu.addItem(item => item.setTitle("Labels").setIcon("tag").onClick(() => new LabelModal(this, file).open()));
		this.addDeleteTicked(menu, file);
	}

	// Keep's "Delete ticked items", if the note has any.
	addDeleteTicked(menu, file, section = "") {
		const open = this.editorOf(file)?.editor.cm.state.doc.toString();
		const any = open !== undefined ? tickedDeletion(open, indentUnit(this.app)).count > 0
			: (this.app.metadataCache.getFileCache(file)?.listItems ?? []).some(item => item.task !== undefined && item.task !== " ");
		if (!any) return;
		menu.addItem(item => {
			item.setTitle("Delete ticked items").setIcon("list-x").onClick(() => void this.deleteTicked(file));
			if (section) item.setSection(section);
		});
	}

	async deleteTicked(file) {
		const unit = indentUnit(this.app);
		let before = "";
		let count = 0;
		const after = await this.editNote(file, text => {
			before = text;
			const deletion = tickedDeletion(text, unit);
			count = deletion.count;
			return ChangeSet.of(deletion.changes, text.length);
		});
		if (!count) return;
		this.undoNotice(`${count} ticked item${count === 1 ? "" : "s"} deleted`, () => this.editNote(file, text => {
			// Back where they were, with what was changed in the note since.
			const undo = ChangeSet.of(tickedDeletion(before, unit).changes, before.length).invert(Text.of(before.split("\n")));
			return undo.map(changeBetween(after, text));
		}));
	}

	async copyNote(file) {
		let path = obsidian.normalizePath(`${file.parent?.path ?? ""}/${file.basename} copy.md`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) {
			path = obsidian.normalizePath(`${file.parent?.path ?? ""}/${file.basename} copy ${i}.md`);
		}
		await this.app.vault.copy(file, path);
		new obsidian.Notice("Copy made");
	}

	// Keep's "⋮" menu of the open note (phones); "More…" has Obsidian's own menu.
	showNoteMenu(view, event) {
		const file = view.file;
		if (!file) return;
		const menu = new obsidian.Menu();
		this.addNoteItems(menu, file, view);
		menu.addSeparator();
		menu.addItem(item => item.setTitle("More…").setIcon("more-horizontal").onClick(() => {
			const more = new obsidian.Menu();
			view.onPaneMenu(more, "more-options");
			more.showAtMouseEvent(event);
		}));
		menu.showAtMouseEvent(event);
	}

	// Bring all top-bar buttons of views showing `file` (or all views) up to date.
	renderButtons(file = null) {
		for (const [view, button] of this.pinButtons) if (!file || view.file === file) this.renderPin(view, button);
		for (const [view, button] of this.archiveButtons) if (!file || view.file === file) this.renderArchive(view, button);
		for (const [view, button] of this.reminderButtons) if (!file || view.file === file) this.renderReminder(view, button);
		for (const view of this.footerViews) {
			if (file && view.file !== file) continue;
			this.renderFooter(view);
			this.renderColor(view);
			this.renderTitle(view);
		}
	}

	// ----- the open note: its colour and its Keep title ----------------------------------------

	// Like Keep, an open note has its colour (the same shade as its card on the board).
	renderColor(view) {
		const value = this.settings.colorButton && view.file ? this.frontmatterOf(view.file)[COLOR_PROPERTY] : null;
		const color = COLORS.some(c => c.id && c.id === value) ? value : null;
		// On the note's own view, not its tab: the tab's next view (the board) had the colour too.
		// (And its pop-up, if it's the one shown there, not one waiting behind it.)
		const targets = [view.containerEl, view.containerEl.closest(".fkm-waiting") ? null : view.containerEl.closest(".modal")].filter(Boolean);
		for (const el of targets) {
			for (const c of COLORS) if (c.id) el.removeClass(`fkm-color-${c.id}`);
			el.toggleClass("fkm-note-colored", !!color);
			if (color) el.addClass(`fkm-color-${color}`);
		}
	}

	// The note's title, like Keep's: a field of its own above the text, in place of
	// Obsidian's title (which is the file name, so it can't hold characters like "/" or
	// ":", and shows "Untitled" for a new note). Empty, it shows "Title" in grey. The
	// title is kept in keep_title; the file name follows it, without the characters a
	// file name can't have.
	renderTitle(view) {
		const sizer = view.contentEl.querySelector(".markdown-source-view .cm-sizer");
		const inline = sizer?.querySelector(":scope > .inline-title:not(.fkm-title)");
		const old = sizer?.querySelector(":scope > .fkm-title");
		const file = view.file;
		if (!this.settings.keepTitles || !inline || !(file instanceof obsidian.TFile) || file.extension !== "md") {
			old?.remove();
			sizer?.removeClass("fkm-has-title");
			view.containerEl.removeClass("fkm-titled");
			return;
		}
		const title = this.titleOf(file);
		sizer.addClass("fkm-has-title");
		// The note's title is here: Obsidian's bar above doesn't show the file's name as a second
		// one (a file name can't hold every title, so the two can differ).
		view.containerEl.addClass("fkm-titled");
		const el = old ?? createDiv({ cls: "fkm-title inline-title", attr: { contenteditable: "plaintext-only", spellcheck: "false", "data-placeholder": "Title" } });
		if (!old) {
			inline.before(el);
			el.addEventListener("keydown", event => {
				if (event.key === "Enter") {
					event.preventDefault();
					// Enter goes on to the note's text, like in Keep.
					const cm = view.editor?.cm;
					if (cm) {
						cm.focus();
						cm.dispatch({ selection: { anchor: bodyStart(cm.state.doc) } });
					}
				} else if (event.key === "Escape") {
					el.textContent = this.titleOf(view.file);
					el.blur();
				}
			});
			// Plain text only: a pasted title brings no formatting or line breaks.
			el.addEventListener("input", () => {
				if (el.textContent.includes("\n")) el.textContent = el.textContent.replace(/\s*\n\s*/g, " ");
			});
			el.addEventListener("blur", () => void this.setTitle(view.file, el.textContent));
		}
		if (document.activeElement !== el && el.textContent !== title) el.textContent = title;
	}

	// The file name for a title: without the characters file names can't have.
	// A file name a link can always find: no characters links or file systems use, no
	// spaces at the start or end, accented letters stored one way (phones and computers would
	// otherwise see two different names).
	safeName(title) {
		return title.normalize("NFC").replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim();
	}

	// The file name for a title - one rule for every name the plugin gives a note (an
	// import, a title typed): safeName's, no dots in front (a hidden file), and short enough
	// for every system (80 characters and 180 bytes at most, cut at a word: longer ones break
	// on phones and Windows). The whole title always stays the note's Keep title.
	nameFor(title) {
		let name = this.safeName(title).replace(/^\.+/, "").trim();
		const fits = s => s.length <= 80 && new TextEncoder().encode(s).length <= 180;
		if (fits(name)) return name;
		const chars = [...name];
		while (chars.length && !fits(chars.join(""))) chars.pop();
		const cut = chars.join("");
		name = (cut.replace(/\s+\S*$/, "") || cut).trim();
		return name;
	}

	async setTitle(file, text) {
		const title = text.replace(/\s+/g, " ").trim();
		if (!file || title === this.titleOf(file)) return;
		await this.editProperties(file, fm => {
			fm[TITLE_PROPERTY] = title; // "" = no title (the file keeps its name)
		});
		await this.nameAfterTitle(file, title);
	}

	// The file's name follows the title (as far as a file name can hold it; another note
	// with that name: "Name 2"). Renamed while another device still had changes of it that
	// hadn't synced, the note comes back there under its former name: those changes are then
	// added to it, and the copy goes (see healReturned).
	async nameAfterTitle(file, title) {
		const name = this.nameFor(title);
		if (!name || name === file.basename) return;
		const folder = file.parent?.path ?? "";
		let path = obsidian.normalizePath(`${folder}/${name}.md`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(path) && path !== file.path; i++) path = obsidian.normalizePath(`${folder}/${name} ${i}.md`);
		if (path === file.path) return;
		this.renamingForTitle = path;
		try {
			await this.app.fileManager.renameFile(file, path);
		} finally {
			this.renamingForTitle = null;
		}
	}

	// Whether a file name says what the title says: the same words (only spaces or characters a
	// file name can't hold differ), or as much of a long title as a file name holds.
	nameSays(name, title) {
		const words = text => String(text).normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
		return words(name) === words(title) || words(name) === words(this.nameFor(String(title)));
	}

	// A title changed some other way than in the note's title line here - in its properties, by
	// another program, or on another device whose version of this plugin doesn't rename (it
	// comes with the sync): the file's name follows too. Once the note has been left alone for a
	// while, not at once: a device that does rename has brought the new name by then, a title
	// being typed in the properties is finished, and nobody is writing in the note on the other
	// device (renamed under it, it would come back there as a second note). Phones wait longer:
	// a computer that's on does it first.
	nameFollowsSoon(file) {
		const timers = this.followTimers ??= new Map();
		window.clearTimeout(timers.get(file));
		timers.set(file, window.setTimeout(() => {
			timers.delete(file);
			this.rememberFollows();
			void this.nameFollows(file);
		}, this.followAfter ?? (obsidian.Platform.isMobile ? 120000 : 30000)));
		this.rememberFollows();
	}

	// Obsidian closed before that: done after the next start.
	rememberFollows() {
		const paths = [...(this.followTimers?.keys() ?? [])].map(file => file.path);
		this.app.saveLocalStorage?.("full-keep-mode-names-to-follow", paths.length ? paths : null);
	}

	resumeFollows() {
		for (const path of this.app.loadLocalStorage?.("full-keep-mode-names-to-follow") ?? []) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof obsidian.TFile) this.nameFollowsSoon(file);
		}
	}

	async nameFollows(file) {
		if (!this.settings.keepTitles || this.app.vault.getAbstractFileByPath(file.path) !== file) return;
		const title = this.titleOf(file);
		if (!title || this.nameSays(file.basename, title)) return;
		// The note under its new name is there already (renamed on another device; the sync hasn't
		// taken the former one away yet): not a second one.
		const there = this.app.vault.getAbstractFileByPath(obsidian.normalizePath(`${file.parent?.path ?? ""}/${this.nameFor(title)}.md`));
		if (there instanceof obsidian.TFile && Math.abs(there.stat.ctime - file.stat.ctime) <= 2000
			&& sameNoteCopies(await this.app.vault.read(there), await this.app.vault.read(file))) return;
		await this.nameAfterTitle(file, title);
	}

	// Notes renamed (here, or on another device - the settings sync): where they were, for a
	// month. Obsidian Sync keeps a note that another device changed before a rename reached it:
	// it comes back under its former name, a second copy of the note. Then the note gets what
	// was changed there and the copy goes to the trash (see healReturned).
	watchRenames() {
		const month = 30 * 24 * 3600 * 1000;
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			if (!(file instanceof obsidian.TFile) || file.extension !== "md" || !this.app.workspace.layoutReady) return;
			// Not from "Untitled" (a new note's first title): another device has hardly changed a note
			// that new, and the next new note is "Untitled" again - never to be taken for a copy.
			if (this.placeholderName(oldPath.split("/").pop().replace(/\.md$/i, ""))) return;
			const now = Date.now();
			const renames = (this.settings.renames ?? []).filter(r => now - r.at < month && r.from !== oldPath && r.from !== file.path);
			for (const r of renames) if (r.to === oldPath) r.to = file.path; // (renamed again: it's here now)
			// The note's text as it was renamed: whether it has changed here since.
			const record = { from: oldPath, to: file.path, at: now };
			const view = this.editorOf(file);
			if (view) record.sum = textSum(view.editor.cm.state.doc.toString());
			renames.push(record);
			this.settings.renames = renames.slice(-300);
			if (view) void this.saveSharedSettings();
			else void this.app.vault.read(file).then(text => { record.sum = textSum(text); }, () => {}).then(() => this.saveSharedSettings());
		}));
		this.registerEvent(this.app.vault.on("create", file => {
			if (file instanceof obsidian.TFile && file.extension === "md" && this.app.workspace.layoutReady) {
				window.setTimeout(() => void this.healReturned(file), 3000); // (once the sync has written it)
			}
		}));
		this.app.workspace.onLayoutReady(() => window.setTimeout(() => {
			for (const r of this.settings.renames ?? []) {
				const file = this.app.vault.getAbstractFileByPath(r.from);
				if (file instanceof obsidian.TFile) void this.healReturned(file);
			}
		}, 5000));
	}

	async healReturned(file) {
		if (this.app.vault.getAbstractFileByPath(file.path) !== file) return;
		const record = (this.settings.renames ?? []).find(r => r.from === file.path && Date.now() - r.at < 30 * 24 * 3600 * 1000);
		const note = record && this.app.vault.getAbstractFileByPath(record.to);
		if (!(note instanceof obsidian.TFile) || note === file) return;
		// A copy the sync brought back was made when the note was (Obsidian Sync keeps that time);
		// a new note given the former name - a new "Untitled", say - wasn't: never taken for one.
		if (Math.abs(file.stat.ctime - note.stat.ctime) > 2000) return;
		// That copy missed the renames since: its links to renamed notes lead to them again.
		const returned = this.relinkRenamed(await this.app.vault.read(file), file);
		if (!sameNoteCopies(await this.app.vault.read(note), returned)) return;
		// Not changed here since the rename: the copy is the note as it is now (lines deleted there
		// stay deleted) - with the note's title. Changed on both: everything of both.
		await this.editNote(note, text => (record.sum && textSum(text) === record.sum ? withTitleOf(text, returned) : mergeCopies(text, returned)));
		await this.app.fileManager.trashFile(file);
		new obsidian.Notice(`"${this.titleOf(note) || note.basename}" came back under its former name, from a device that had changed it before the new name reached it: those changes are in the note now (the copy is in the trash).`, 15000);
	}

	// Links to notes renamed (that a copy from before the renames still has): to their new names.
	relinkRenamed(text, except) {
		const moved = new Map();
		for (const r of this.settings.renames ?? []) {
			const to = this.app.vault.getAbstractFileByPath(r.to);
			const from = r.from.replace(/\.md$/i, "");
			const name = from.split("/").pop();
			const there = this.app.metadataCache.getFirstLinkpathDest(name, "");
			if (!(to instanceof obsidian.TFile) || (there && there !== except)) continue;
			moved.set(name.toLowerCase(), to.basename);
			moved.set(from.toLowerCase(), to.path.replace(/\.md$/i, ""));
		}
		if (!moved.size) return text;
		return text.replace(/(!?\[\[)([^\]|#^\n]+)([#^][^\]|\n]*)?(\|[^\]\n]*)?\]\]/g, (all, open, target, sub, alias) => {
			const to = moved.get(target.trim().replace(/\.md$/i, "").toLowerCase());
			return to ? `${open}${to}${sub ?? ""}${alias ?? ""}]]` : all;
		});
	}

	// ----- below the note: labels and "Edited ..." (like Keep) ---------------------------------

	// Outside the editor's text, so it can't be edited by accident and Ctrl+A doesn't select it.
	renderFooter(view) {
		const sizer = view.contentEl.querySelector(".markdown-source-view .cm-sizer");
		const old = sizer?.querySelector(":scope > .fkm-note-footer");
		const file = view.file;
		if (!this.settings.noteFooter || !sizer || !(file instanceof obsidian.TFile) || file.extension !== "md") {
			old?.remove();
			sizer?.removeClass("fkm-has-footer");
			return;
		}
		sizer.addClass("fkm-has-footer");
		const footer = old ?? createDiv({ cls: "fkm-note-footer" });
		if (!old) {
			const content = sizer.querySelector(":scope > .cm-contentContainer");
			if (content) content.after(footer);
			else sizer.appendChild(footer);
		}
		footer.empty();
		const cache = this.app.metadataCache.getFileCache(file) ?? {};
		const fm = cache.frontmatter ?? {};
		// Labels: the note's tags (from its properties), except "archived".
		const tags = [...new Set((obsidian.parseFrontMatterTags(fm) ?? []).map(tag => tag.replace(/^#/, "")))]
			.filter(tag => tag.toLowerCase() !== ARCHIVE_TAG);
		const labels = footer.createDiv({ cls: "fkm-labels" });
		for (const tag of tags) {
			const chip = labels.createSpan({ cls: "fkm-label", text: tag });
			chip.setAttribute("aria-label", "Show all notes with this label");
			chip.addEventListener("click", () => void this.showOnBoard(`label:${tag}`));
		}
		// Add or remove labels, like Keep's "Add label".
		const add = labels.createSpan({ cls: "fkm-label fkm-label-add", attr: { "aria-label": "Labels" } });
		obsidian.setIcon(add.createSpan({ cls: "fkm-label-add-icon" }), tags.length ? "pencil" : "plus");
		if (!tags.length) add.createSpan({ text: "Label" });
		add.addEventListener("click", () => new LabelModal(this, file).open());
		const edited = obsidian.moment(file.stat.mtime);
		const createdValue = fm[CREATED_PROPERTY];
		const created = createdValue ? obsidian.moment(String(createdValue)) : obsidian.moment(file.stat.ctime);
		const info = footer.createDiv({ cls: "fkm-edited", text: `Edited ${this.keepDate(edited)}` });
		if (created.isValid()) info.setAttribute("aria-label", `Created ${this.keepDate(created)}`);
	}

	// Keep's short dates: "14:05" today, "10 Nov" this year, "10 Nov 2024" before.
	// With `withTime` (reminders): "Today, 18:00", "Tomorrow, 08:00", "10 Nov, 08:00".
	keepDate(time, withTime = false) {
		const now = obsidian.moment();
		if (withTime) {
			const day = time.isSame(now, "day") ? "Today"
				: time.isSame(now.clone().add(1, "day"), "day") ? "Tomorrow"
					: time.format(time.isSame(now, "year") ? "D MMM" : "D MMM YYYY");
			return `${day}, ${time.format("HH:mm")}`;
		}
		if (time.isSame(now, "day")) return time.format("HH:mm");
		if (time.isSame(now, "year")) return time.format("D MMM");
		return time.format("D MMM YYYY");
	}

	applyBodyClasses() {
		document.body.toggleClass("fkm-hide-properties", this.settings.hideProperties);
		document.body.addClass("fkm-keep"); // e.g. notices at the bottom on phones, like Keep's
		// iPhones get Keep's exact side margins: their screens are flat. Other phones get
		// Obsidian's wider ones, clear of screens that curve at the sides (styles.css).
		document.body.toggleClass("fkm-ios", obsidian.Platform.isIosApp);
	}

	// ----- archive --------------------------------------------------------------------------

	isArchived(file) {
		if (!file) return false;
		const value = this.frontmatterOf(file)[ARCHIVE_PROPERTY];
		if (value === true || value === "true") return true;
		const tags = obsidian.getAllTags(this.app.metadataCache.getFileCache(file) ?? {}) ?? [];
		return tags.some(tag => tag.toLowerCase() === `#${ARCHIVE_TAG}`);
	}

	renderArchive(view, button) {
		const archived = this.isArchived(view.file);
		button.toggleClass("is-archived", archived);
		button.setAttribute("aria-label", archived ? "Unarchive" : "Archive");
		obsidian.setIcon(button, archived ? "archive-restore" : "archive");
	}

	// Like Keep: archive or unarchive, with "Undo" in the confirmation. A pinned note is
	// unpinned as it's archived (Undo pins it again).
	async toggleArchive(view) {
		const file = view.file;
		if (!file || file.extension !== "md") return;
		const archive = !this.isArchived(file);
		const pinned = this.isPinned(file);
		this.cardsMove();
		await this.setArchived(file, archive);
		this.undoNotice(archive ? (pinned ? "Note unpinned and archived" : "Note archived") : "Note unarchived",
			() => this.setArchived(file, !archive, { pinned }));
	}

	// Keep's confirmation, with "Undo".
	undoNotice(text, undo) {
		const fragment = createFragment(f => {
			f.appendText(`${text}. `);
			const link = f.createEl("a", { text: "Undo", href: "#" });
			link.addEventListener("click", event => {
				event.preventDefault();
				void undo();
			});
		});
		new obsidian.Notice(fragment, 6000);
	}

	// Archived, a note isn't pinned; unarchived, it's pinned only if `pinned` says so.
	async setArchived(file, archive, { pinned = false } = {}) {
		if (archive) {
			await this.editProperties(file, fm => {
				fm[ARCHIVE_PROPERTY] = true;
				delete fm[PIN_PROPERTY];
			});
			return;
		}
		await this.editProperties(file, fm => {
			delete fm[ARCHIVE_PROPERTY];
			if (pinned) fm[PIN_PROPERTY] = true;
			else delete fm[PIN_PROPERTY];
			if (Array.isArray(fm.tags)) {
				fm.tags = fm.tags.filter(tag => String(tag).replace(/^#/, "").toLowerCase() !== ARCHIVE_TAG);
				if (!fm.tags.length) delete fm.tags;
			}
		});
		// The tag may also be written in the note itself (e.g. by an import): remove it there too.
		// A line that held only the tag goes away.
		const tag = new RegExp(`(^|[ \\t])#${ARCHIVE_TAG}(?=\\s|$)`, "gi");
		await this.editNote(file, text => text.split("\n").flatMap(line => {
			if (!line.match(tag)) return [line];
			const rest = line.replace(tag, "$1").trimEnd();
			return rest.trim() ? [rest] : [];
		}).join("\n"));
	}

	// ----- reminders --------------------------------------------------------------------------

	reminderOf(file) {
		const value = this.frontmatterOf(file)[REMINDER_PROPERTY];
		if (!value) return null;
		const time = obsidian.moment(String(value));
		return time.isValid() ? time : null;
	}

	renderReminder(view, button) {
		const time = this.reminderOf(view.file);
		button.toggleClass("has-reminder", !!time);
		button.setAttribute("aria-label", time ? `Reminder: ${time.format("ddd D MMM, HH:mm")}` : "Remind me");
		obsidian.setIcon(button, time ? "bell-ring" : "bell");
	}

	async setReminder(file, time) {
		await this.editProperties(file, fm => {
			if (time) fm[REMINDER_PROPERTY] = time.format("YYYY-MM-DDTHH:mm");
			else delete fm[REMINDER_PROPERTY];
		});
		// A changed reminder may fire again.
		delete this.settings.firedReminders[file.path];
		await this.saveSharedSettings();
	}

	// Show every reminder that is due and hasn't been shown yet. Called every
	// 20 seconds while Obsidian runs, and once at start (catching up on any that
	// fell due while Obsidian was closed).
	async checkReminders(atStart = false) {
		// Not from a copy of the plugin that was turned off (an update or a reload):
		// a reminder would show twice.
		if (!this._loaded || !this.settings.reminders) return;
		const now = obsidian.moment();
		const fired = this.settings.firedReminders;
		const due = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const time = this.reminderOf(file);
			if (!time || time.isAfter(now)) continue;
			const key = time.format("YYYY-MM-DDTHH:mm");
			if (fired[file.path] === key) continue;
			fired[file.path] = key;
			due.push({ file, time });
		}
		if (!due.length) return;
		await this.saveSharedSettings();
		for (const { file, time } of due) this.showReminder(file, time, atStart || now.diff(time, "minutes") > 2);
	}

	// Asks once, ever (on all synced devices): a week after a successful import from
	// Keep, or after two weeks of use without one.
	async maybeAskForStar(now = Date.now()) {
		const s = this.settings;
		if (s.starAsked || this.importing) return false;
		if (!s.firstUsed) {
			s.firstUsed = now;
			await this.saveSharedSettings();
			return false;
		}
		const due = s.importedAt ? s.importedAt + STAR_ASK_AFTER_IMPORT : s.firstUsed + STAR_ASK_AFTER;
		if (now < due) return false;
		s.starAsked = true;
		await this.saveSharedSettings();
		let notice = null;
		const fragment = createFragment(f => {
			f.appendText("Hi, Gabriel here, the maker of Full Keep Mode. If it made your move from Keep easier, a star on GitHub or a coffee is a quick way to say thanks, and it keeps me improving the plugin. ");
			const link = (text, url, cls) => {
				const a = f.createEl("a", { text, href: url, cls });
				a.addEventListener("click", event => {
					event.preventDefault();
					window.open(url);
					notice?.hide();
				});
				f.appendText(" · ");
			};
			link("Star on GitHub", REPO_URL, "fkm-star-link");
			link("Buy me a coffee", KOFI_URL, "fkm-coffee-link");
			const no = f.createEl("a", { text: "No thanks", href: "#", cls: "fkm-star-no" });
			no.addEventListener("click", event => {
				event.preventDefault();
				notice?.hide();
			});
		});
		notice = new obsidian.Notice(fragment, 0); // until clicked away
		return true;
	}

	showReminder(file, time, missed) {
		const title = this.titleOf(file) || file.basename; // (its title, as on its card)
		const fragment = createFragment(f => {
			f.createEl("b", { text: missed ? "Missed reminder" : "Reminder" });
			f.appendText(` (${time.format("ddd D MMM, HH:mm")}): ${title} `);
			const open = f.createEl("a", { text: "Open", href: "#" });
			open.addEventListener("click", event => {
				event.preventDefault();
				void this.openNoteOnBoard(file);
			});
		});
		new obsidian.Notice(fragment, 0); // stays until clicked away, like a Keep reminder
		// A system notification too, on desktop (also when Obsidian is in the background).
		if (!obsidian.Platform.isMobile && typeof Notification !== "undefined") {
			const show = () => new Notification(missed ? "Missed reminder" : "Reminder", { body: title });
			if (Notification.permission === "granted") show();
			else if (Notification.permission !== "denied") void Notification.requestPermission().then(p => p === "granted" && show());
		}
	}

	// ----- the selection recorder (for bug reports from phones) --------------------------------

	logSelection(kind, data) {
		if (!this.selectionLog || this.selectionLog.length > 3000) return;
		this.selectionLog.push({ t: Math.round(performance.now() - this.selectionLogStart), kind, ...data });
	}

	async toggleSelectionLog() {
		if (!this.selectionLog) {
			this.selectionLog = [];
			this.selectionLogStart = performance.now();
			const describe = node => {
				if (!node) return null;
				const el = node.nodeType === 3 ? node.parentElement : node;
				const line = el?.closest?.(".cm-line");
				const cls = el?.className && typeof el.className === "string" ? el.className.split(" ").slice(0, 2).join(".") : el?.nodeName;
				return `${line ? JSON.stringify(line.textContent.slice(0, 14)) : "-"} ${node.nodeType === 3 ? "#text" : cls}`;
			};
			const onSelection = () => {
				const sel = window.getSelection();
				this.logSelection("dom", { anchor: `${describe(sel?.anchorNode)}@${sel?.anchorOffset}`, focus: `${describe(sel?.focusNode)}@${sel?.focusOffset}`, collapsed: sel?.isCollapsed });
			};
			let lastMove = 0;
			const onTouch = event => {
				if (event.type === "touchmove" && performance.now() - lastMove < 80) return;
				if (event.type === "touchmove") lastMove = performance.now();
				const t = event.changedTouches[0];
				this.logSelection(event.type, { x: Math.round(t?.clientX ?? 0), y: Math.round(t?.clientY ?? 0), target: describe(event.target), stopped: event.defaultPrevented });
			};
			const onInput = event => this.logSelection(event.type, { input: event.inputType ?? null, key: event.key ?? null });
			const listeners = [["selectionchange", onSelection], ["touchstart", onTouch], ["touchmove", onTouch], ["touchend", onTouch],
				["touchcancel", onTouch], ["beforeinput", onInput], ["keydown", onInput], ["copy", onInput], ["contextmenu", onInput]];
			listeners.forEach(([type, fn]) => document.addEventListener(type, fn, { capture: true, passive: true }));
			this.selectionLogOff = () => listeners.forEach(([type, fn]) => document.removeEventListener(type, fn, { capture: true }));
			new obsidian.Notice("Recording selections. Do what goes wrong, then run \"Record selections\" again to save.");
			return;
		}
		this.selectionLogOff?.();
		const log = this.selectionLog;
		this.selectionLog = null;
		const device = `${obsidian.Platform.isIosApp ? "iOS" : obsidian.Platform.isAndroidApp ? "Android" : "desktop"} ${navigator.userAgent}`;
		const text = `Full Keep Mode ${this.manifest.version}, ${device}\n\n\`\`\`\n${log.map(e => JSON.stringify(e)).join("\n")}\n\`\`\`\n`;
		const path = "Full Keep Mode selection log.md";
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof obsidian.TFile) await this.app.vault.modify(file, text);
		else await this.app.vault.create(path, text);
		new obsidian.Notice(`Saved ${log.length} steps to "${path}".`);
	}

	// ----- changing a note ----------------------------------------------------------------
	// A note open in an editor (a tab, the pop-up, or loaded for it) is changed in that
	// editor, which then saves it. Changed on disk underneath it, Obsidian merges that with
	// what's just been typed and not saved yet - typed at the same place (a new note's first
	// words, the properties its title brings) it came out in front of the properties, or
	// was lost. Every change the plugin makes to a note's text or properties goes here.

	// The editor a note is open in (where it can be typed in), or null.
	editorOf(file) {
		const views = this.app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view);
		for (const entry of this.popupPool ?? []) if (entry.leaf?.view) views.push(entry.leaf.view);
		return views.find(view => view instanceof obsidian.MarkdownView && view.file === file
			&& view.getMode() === "source" && view.editor?.cm) ?? null;
	}

	// `change`: the note's text -> its new text, or the changes to it (a ChangeSet: the cursor
	// stays at its place in the text, and what moves is seen moving). Returns the new text.
	async editNote(file, change) {
		const view = this.editorOf(file);
		const applied = (text, made) => (typeof made === "string" ? made : made.apply(Text.of(text.split("\n"))).toString());
		if (!view) return this.app.vault.process(file, text => applied(text, change(text)));
		const cm = view.editor.cm;
		const old = cm.state.doc.toString();
		const made = change(old);
		const text = applied(old, made);
		if (text !== old) {
			const changes = typeof made === "string" ? changeBetween(old, text) : made;
			let from = old.length;
			changes.iterChangedRanges(fromA => { from = Math.min(from, fromA); });
			// A step of its own for Undo, as when Obsidian loaded the change from the file (kept
			// out of the history, Undo of the edits before it lands in the wrong place).
			const spec = { changes, annotations: [ownEdit.of(true), isolateHistory.of("full")] };
			if (from < bodyStart(cm.state.doc)) {
				// In the properties: Obsidian lets only changes that bypass the editor's filters
				// in there. The cursor goes below them (what the filters would do).
				const start = bodyStart(changes.apply(cm.state.doc));
				const sel = cm.state.selection.map(changes);
				spec.selection = EditorSelection.create(sel.ranges.map(r => EditorSelection.range(Math.max(r.anchor, start), Math.max(r.head, start))), sel.mainIndex);
				spec.filter = false;
			}
			if (typeof made === "string") {
				const restoreScroll = keepScroll(cm);
				cm.dispatch(spec);
				restoreScroll();
			} else glide(cm, spec);
		}
		await view.save();
		return text;
	}

	// `change`: gets the note's properties to change (like Obsidian's processFrontMatter).
	async editProperties(file, change) {
		if (!this.editorOf(file)) return this.app.fileManager.processFrontMatter(file, change);
		await this.editNote(file, text => {
			const info = obsidian.getFrontMatterInfo(text);
			const properties = (info.exists ? obsidian.parseYaml(info.frontmatter) : null) ?? {};
			change(properties);
			const yaml = Object.keys(properties).length ? obsidian.stringifyYaml(properties) : "";
			const body = info.exists ? text.slice(info.contentStart) : text;
			return (yaml ? `---\n${yaml}---\n` : "") + body; // (no properties left: no block, like Obsidian's)
		});
	}

	// ----- pin and colour -----------------------------------------------------------------

	frontmatterOf(file) {
		return file ? this.app.metadataCache.getFileCache(file)?.frontmatter ?? {} : {};
	}

	// Like Keep, an archived note is never pinned (archiving unpins it, pinning unarchives it).
	isPinned(file) {
		const value = this.frontmatterOf(file)[PIN_PROPERTY];
		return (value === true || value === "true") && !this.isArchived(file);
	}

	renderPin(view, button) {
		const pinned = this.isPinned(view.file);
		button.toggleClass("is-pinned", pinned);
		button.setAttribute("aria-label", pinned ? "Unpin" : "Pin");
		obsidian.setIcon(button, pinned ? PINNED_ICON : PIN_ICON);
	}

	async togglePin(view) {
		const file = view.file;
		if (!file || file.extension !== "md") return;
		const pinned = this.isPinned(file);
		const archived = this.isArchived(file);
		// Like Keep: pinned or unpinned, the note goes to the top of its section.
		const top = this.app.vault.getMarkdownFiles().reduce((max, f) => {
			const order = Number(this.frontmatterOf(f)[ORDER_PROPERTY]);
			return f !== file && Number.isFinite(order) ? Math.max(max, order) : max;
		}, 0);
		this.cardsMove();
		await this.editProperties(file, fm => {
			if (pinned) delete fm[PIN_PROPERTY];
			else fm[PIN_PROPERTY] = true;
			fm[ORDER_PROPERTY] = top + 1;
		});
		// Pinning an archived note brings it back from the archive, like in Keep.
		if (!pinned && archived) {
			await this.setArchived(file, false, { pinned: true });
			this.undoNotice("Note unarchived and pinned", () => this.setArchived(file, true));
		}
	}

	showColorMenu(view, event) {
		const file = view.file;
		if (!file || file.extension !== "md") return;
		const current = this.frontmatterOf(file)[COLOR_PROPERTY] ?? null;
		const menu = new obsidian.Menu();
		// Not the phone's own menu (Obsidian 1.16): it shows every icon in black, no colours.
		menu.setUseNativeMenu?.(false);
		for (const color of COLORS) {
			menu.addItem(item => {
				item.setTitle(color.name)
					.setChecked(color.id === current)
					.onClick(() => this.setColor(file, color.id));
				const icon = item.dom?.querySelector?.(".menu-item-icon");
				if (icon) {
					obsidian.setIcon(icon, "circle");
					icon.addClass("fkm-color-swatch");
					if (color.hex) icon.style.setProperty("--fkm-swatch", color.hex);
				}
			});
		}
		if (event instanceof MouseEvent) menu.showAtMouseEvent(event);
		else menu.showAtPosition({ x: 0, y: 0 });
	}

	async setColor(file, colorId) {
		await this.editProperties(file, fm => {
			if (colorId) fm[COLOR_PROPERTY] = colorId;
			else delete fm[COLOR_PROPERTY];
		});
	}

	// Drag an item by its grip: up/down to move it, sideways to indent/outdent.
	// Like Keep: an item carries its sub-items along; dropped at the top level
	// below another item, it lands after that item's sub-items; moved out in
	// place, the sub-items below it become its own; indented, it and its
	// sub-items become sub-items of the item above (two levels).
	startItemDrag(view, grip, event) {
		if (event.pointerType === "mouse" && event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const unit = indentUnit(this.app);
		const doc = view.state.doc;
		const line = doc.lineAt(view.posAtDOM(grip));
		const block = findBlock(doc, line.number, unit);
		if (!block) return;
		const items = block.items;
		const index = items.findIndex(item => item.line === line.number);
		if (index < 0) return;
		const unitEnd = descendantsEnd(items, index); // the item plus its sub-items
		const base = baseDepth(items);
		const rest = [...items.slice(0, index), ...items.slice(unitEnd)];
		const hidden = tickedLayout(items, this.settings).hidden; // in the ticked section
		const original = doc.sliceString(doc.line(block.fromLine).from, doc.line(block.toLine).to);
		const startX = event.clientX;
		const startY = event.clientY;
		const hadFocus = view.hasFocus;
		endGlides(view);
		let restoreScroll = keepScroll(view); // where the note was when the drag started
		// The item's lines, with its sub-items', lifted: a copy of them follows the pointer, and the
		// other items make room where it would land, like in Keep.
		const endLine = unitEnd < items.length ? items[unitEnd].line - 1 : block.toLine;
		const numberOf = el => view.state.doc.lineAt(view.posAtDOM(el)).number;
		const drawn = () => [...view.contentDOM.querySelectorAll(":scope > .cm-line")];
		const lines = drawn().map(el => ({ el, n: numberOf(el), rect: el.getBoundingClientRect() }))
			.filter(({ n }) => n >= line.number && n <= endLine);
		const height = lines.reduce((sum, { rect }) => sum + rect.height, 0);
		const picture = pictureOf(view, lines);
		picture.addClass("is-lifted");
		lines.forEach(({ el }) => el.addClass("fkm-item-dragging"));
		const restAt = new Map(); // line -> the place of its item among the others
		rest.forEach((item, i) => { for (let k = 0; k <= item.extra.length; k++) restAt.set(item.line + k, i); });
		const room = new Map(drawn().map(el => [el, { by: 0, move: null }])); // how far a line has moved out of the way
		const makeRoom = landAt => {
			for (const el of drawn()) {
				const n = numberOf(el);
				const at = restAt.get(n);
				const by = at === undefined ? 0 : n > endLine && at < landAt ? -height : n < line.number && at >= landAt ? height : 0;
				const was = room.get(el);
				if (was?.by === by) continue;
				// (Only now scrolled into sight: there at once.)
				const from = was ? new DOMMatrix(getComputedStyle(el).transform).m42 : by;
				const move = el.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${by}px)` }],
					{ duration: was && !wantsCalm() ? 160 : 0, easing: GLIDE.easing, fill: "forwards" });
				was?.move?.cancel();
				room.set(el, { by, move });
			}
		};
		let drop = null;

		const itemAtLine = n => {
			let i = 0;
			while (i + 1 < items.length && items[i + 1].line <= n) i++;
			while (i > 0 && hidden.has(i)) i--;
			return i;
		};

		let lastPointer = null;
		const autoScroll = edgeAutoScroll(scrollParent(view.scrollDOM), () => {
			if (lastPointer) onMove({ clientX: lastPointer.x, clientY: lastPointer.y, preventDefault() {} }, true);
		});
		let scrolled = false;

		const onMove = (e, fromScroll = false) => {
			e.preventDefault();
			lastPointer = { x: e.clientX, y: e.clientY };
			if (fromScroll) scrolled = true;
			else autoScroll.update(e.clientY);
			const state = view.state;
			// By the lines' own places, not where they've moved to, making room.
			const pos = view.lineBlockAtHeight(e.clientY - view.documentTop).from;
			const n = Math.max(block.fromLine, Math.min(block.toLine, state.doc.lineAt(pos).number));
			const over = itemAtLine(n);
			let below = over + 1;
			while (below < items.length && hidden.has(below)) below++;
			const lastLine = below < items.length ? items[below].line - 1 : block.toLine;
			const top = view.documentTop + view.lineBlockAt(state.doc.line(items[over].line).from).top;
			const bottom = view.documentTop + view.lineBlockAt(state.doc.line(lastLine).from).bottom;
			const after = e.clientY > (top + bottom) / 2;
			let insertAt = over + (after ? 1 : 0);
			if (insertAt > index && insertAt <= unitEnd) insertAt = index; // onto itself: indent only
			const inPlace = insertAt === index;
			// The item shown above the drop place (ticked items are in the ticked section).
			let above = insertAt - 1;
			while (above >= 0 && (hidden.has(above) || (above >= index && above < unitEnd))) above--;
			const prev = above < 0 ? undefined : items[above];
			const shift = Math.round((e.clientX - startX) / INDENT_STEP);
			const depth = Math.max(base, Math.min(this.maxDepth(base, prev), items[index].depth + shift));
			// It lands right after that item (moved sideways in place: only to go in under it).
			const restInsert = inPlace && depth <= items[index].depth ? index
				: above < 0 ? 0 : above < index ? above + 1 : above + 1 - (unitEnd - index);
			// Dropped somewhere else: never take another item's sub-items away.
			let landAt = restInsert;
			if (!inPlace || restInsert !== index) while (landAt < rest.length && rest[landAt].depth > depth) landAt++;
			drop = { landAt, depth };
			picture.style.transform = `translate(${(depth - items[index].depth) * INDENT_STEP}px, ${e.clientY - startY}px)`;
			makeRoom(landAt);
		};

		const finish = e => {
			autoScroll.stop();
			// Scrolled while dragging: the note stays where the item was dropped.
			if (scrolled) restoreScroll = keepScroll(view);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", finish);
			window.removeEventListener("pointercancel", finish);
			// Where it was let go: it glides from there to its place.
			const held = new Map(lines.map(({ n }, i) => [n, picture.children[i].getBoundingClientRect()]));
			picture.remove();
			view.dom.querySelectorAll(".fkm-item-dragging").forEach(el => el.removeClass("fkm-item-dragging"));
			// Every line at its own place again; let go without a change, it's seen going back there.
			const settleLines = back => {
				const seen = [...room.keys()].filter(el => el.isConnected).map(el => [el, el.getBoundingClientRect()]);
				room.forEach(({ move }) => move?.cancel());
				if (!back || wantsCalm()) return;
				for (const { el, n } of lines) seen.push([el, held.get(n)]);
				const last = new Map(seen); // (the dragged lines: from where they were let go)
				for (const [el, rect] of last) if (el.isConnected) glideFrom(el, rect);
			};
			// Phones: keep the keyboard closed and the note where it was.
			const settle = () => {
				if (!hadFocus && view.hasFocus) view.contentDOM.blur();
				restoreScroll();
			};
			settle();
			[50, 150, 400].forEach(ms => setTimeout(settle, ms));
			const now = view.state.doc;
			const same = block.toLine <= now.lines && now.sliceString(now.line(block.fromLine).from, now.line(block.toLine).to) === original;
			const placed = e.type === "pointerup" && drop && same && this.placeItem(view, block, index, drop.landAt, drop.depth, held);
			settleLines(!placed && same);
		};

		grip.setPointerCapture(event.pointerId);
		// On the window: scrolled far, the editor drops the grip from the page.
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", finish);
		window.addEventListener("pointercancel", finish);
	}

	// Put item `index` (with its sub-items) at `landAt` among the other items, at `depth`.
	// `from`: where its lines were let go (see writeItems).
	placeItem(view, block, index, landAt, depth, from = null) {
		const unit = indentUnit(this.app);
		const items = block.items;
		const unitEnd = descendantsEnd(items, index);
		const base = baseDepth(items);
		const rest = [...items.slice(0, index), ...items.slice(unitEnd)];
		const moved = items.slice(index, unitEnd).map(item => ({ ...item }));
		const shiftBy = depth - moved[0].depth;
		const cap = this.depthCap(base);
		// The item gets the new level; its sub-items stay below it, but never deeper
		// than allowed (with two levels they all become sub-items of the same item).
		moved.forEach((item, i) => {
			item.depth = i === 0 ? depth : Math.min(Math.max(item.depth + shiftBy, depth + 1), cap);
		});
		const others = rest.map(item => ({ ...item }));
		return writeItems(view, block, [...others.slice(0, landAt), ...moved, ...others.slice(landAt)], unit, from);
	}

	// Indent (+1) or outdent (-1) the item on a line in place, like dragging its grip
	// sideways: Keep's swipe on an item on phones.
	shiftItem(view, lineNo, delta) {
		const block = findBlock(view.state.doc, lineNo, indentUnit(this.app));
		if (!block) return false;
		const items = block.items;
		const index = items.findIndex(item => item.line <= lineNo && lineNo <= item.line + item.extra.length);
		if (index < 0) return false;
		const base = baseDepth(items);
		const rest = [...items.slice(0, index), ...items.slice(descendantsEnd(items, index))];
		// Under the item shown above it: ticked items in between are in the ticked section.
		const hidden = tickedLayout(items, this.settings).hidden;
		let above = index - 1;
		while (above >= 0 && hidden.has(above)) above--;
		const depth = Math.max(base, Math.min(this.maxDepth(base, items[above]), items[index].depth + delta));
		if (depth === items[index].depth) return false;
		// Moved in under it, it comes right after it (before the hidden ones in between).
		let landAt = depth > items[index].depth && above < index - 1 ? above + 1 : index;
		while (landAt < index && rest[landAt].depth > depth) landAt++;
		this.placeItem(view, block, index, landAt, depth);
		return true;
	}

	// ----- the board ------------------------------------------------------------------------
	// The board is a view of a .base file (Obsidian's Bases): the .base file says which
	// notes are on it (Board: not archived; Archive: archived), KeepBoardView draws them.

	// One search / label filter for all boards, like Keep's.
	async setFilter(change) {
		const filter = this.boardFilter;
		Object.assign(filter, change);
		if ("text" in change) {
			const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
			if (!words.length) {
				filter.text = "";
				filter.matches = null;
			} else {
				const run = (this.searchRun = (this.searchRun ?? 0) + 1);
				const matches = new Set();
				// Only the notes on the boards: a search shows nothing else, and reading every
				// note of a big vault made it slow.
				const onBoards = new Set();
				for (const board of this.boards) for (const entry of board.data?.data ?? []) if (entry.file) onBoards.add(entry.file);
				// And the archived notes: like Keep, a search shows them too (below the others).
				if (onBoards.size) for (const file of this.app.vault.getMarkdownFiles()) if (this.isArchived(file)) onBoards.add(file);
				for (const file of onBoards.size ? onBoards : this.app.vault.getMarkdownFiles()) {
					const haystack = [this.titleOf(file), file.basename, ...this.labelsOf(file), await this.app.vault.cachedRead(file)]
						.join("\n").toLowerCase();
					if (words.every(word => haystack.includes(word))) matches.add(file.path);
				}
				if (run !== this.searchRun) return; // a newer search is running
				filter.matches = matches;
			}
		}
		this.boards.forEach(board => board.renderSoon());
		this.renderSearchBars();
		this.labelsView()?.render();
	}

	// Archived notes that match the search (a board shows them in a section of their own).
	archivedMatches() {
		const matches = this.boardFilter.text ? this.boardFilter.matches : null;
		if (!matches) return [];
		return [...matches].map(path => this.app.vault.getAbstractFileByPath(path))
			.filter(file => file instanceof obsidian.TFile && this.isArchived(file));
	}

	passes(file, filter = this.boardFilter) {
		if (filter.tag && !this.labelsOf(file).some(tag => tag.toLowerCase() === filter.tag.toLowerCase())) return false;
		if (filter.reminders && !this.reminderOf(file)) return false;
		if (filter.text && !filter.matches?.has(file.path)) return false;
		return true;
	}

	// The note's labels: the tags in its properties, without "#" (hashtags in the
	// text stay text, like in Keep).
	labelsOf(file) {
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		return [...new Set((obsidian.parseFrontMatterTags(fm) ?? []).map(tag => tag.replace(/^#/, "")))];
	}

	// The board's top bar, like Keep's: ☰ for the side menu, what the board shows (on a
	// computer: "Notes", a label, "Reminders" or "Archive") and the search field, always
	// visible. On a phone it's one rounded search bar with ☰ in it, like Keep's app.
	searchBar() {
		const filter = this.boardFilter;
		const top = createDiv({ cls: "fkm-board-bar" });
		const menu = top.createSpan({ cls: "fkm-search-menu clickable-icon", attr: { "aria-label": "Labels and archive" } });
		obsidian.setIcon(menu, "menu");
		menu.addEventListener("click", () => void this.toggleLabelsView());
		const heading = top.createDiv({ cls: "fkm-board-heading" });
		heading.createSpan({ cls: "fkm-board-heading-icon" });
		heading.createSpan({ cls: "fkm-board-heading-text" });
		const bar = top.createDiv({ cls: "fkm-search" });
		obsidian.setIcon(bar.createSpan({ cls: "fkm-search-icon" }), "search");
		const chip = bar.createSpan({ cls: "fkm-search-chip" });
		const input = bar.createEl("input", { type: "search", placeholder: "Search your notes", value: filter.text });
		const clear = bar.createSpan({ cls: "fkm-search-clear clickable-icon", attr: { "aria-label": "Clear search" } });
		obsidian.setIcon(clear, "x");
		let timer = null;
		input.addEventListener("input", () => {
			clearTimeout(timer);
			timer = setTimeout(() => void this.setFilter({ text: input.value }), 200);
		});
		input.addEventListener("keydown", event => {
			if (event.key === "Escape") {
				input.value = "";
				void this.setFilter({ text: "" });
			}
		});
		clear.addEventListener("click", () => {
			input.value = "";
			this.activeLabel = "notes";
			void this.setFilter({ text: "", tag: null, reminders: false });
		});
		chip.addEventListener("click", () => {
			this.activeLabel = "notes";
			void this.setFilter({ tag: null, reminders: false });
		});
		this.renderSearchBar(top);
		return top;
	}

	renderSearchBar(bar) {
		const filter = this.boardFilter;
		const heading = bar.querySelector(".fkm-board-heading");
		if (heading) {
			const [icon, text] = bar.closest(".fkm-board.fkm-archive") ? ["archive", "Archive"]
				: filter.tag ? ["tag", filter.tag] : filter.reminders ? ["bell", "Reminders"] : ["lightbulb", "Notes"];
			obsidian.setIcon(heading.querySelector(".fkm-board-heading-icon"), icon);
			heading.querySelector(".fkm-board-heading-text").setText(text);
		}
		const chip = bar.querySelector(".fkm-search-chip");
		const label = filter.tag ? filter.tag : filter.reminders ? "Reminders" : "";
		chip.empty();
		chip.toggleClass("is-active", !!label);
		if (label) {
			chip.createSpan({ text: label });
			obsidian.setIcon(chip.createSpan({ cls: "fkm-search-chip-x" }), "x");
			chip.setAttribute("aria-label", "Show all notes");
		}
		const input = bar.querySelector("input");
		if (document.activeElement !== input && input.value !== filter.text) input.value = filter.text;
		bar.querySelector(".fkm-search-clear").toggleClass("is-visible", !!(filter.text || label));
	}

	renderSearchBars() {
		document.querySelectorAll(".fkm-board-bar").forEach(bar => this.renderSearchBar(bar));
	}

	// "Take a note…", with Keep's checkbox icon for a new list at its right end.
	takeNoteBar() {
		const el = createDiv({ cls: "fkm-take-note" });
		obsidian.setIcon(el.createSpan({ cls: "fkm-take-note-icon" }), "plus");
		el.createSpan({ cls: "fkm-take-note-text", text: "Take a note…" });
		const list = el.createSpan({ cls: "fkm-take-note-list clickable-icon", attr: { "aria-label": "New list" } });
		obsidian.setIcon(list, "square-check-big");
		// A note taken while the board shows a label gets that label, like in Keep.
		el.addEventListener("click", event => void this.newNote({ list: list.contains(event.target), tag: this.boardFilter.tag }));
		return el;
	}

	// The board view in a leaf, if it shows one.
	boardOf(leaf) {
		const view = leaf?.view?.controller?.view;
		return view instanceof KeepBoardView ? view : null;
	}

	// The tabs with a board ({ leaf, path: its .base file, view: the name of the view it shows }),
	// also those Obsidian hasn't loaded yet: after a start, a tab in the background only knows
	// which file it will show.
	async boardTabs() {
		const tabs = [];
		for (const leaf of this.app.workspace.getLeavesOfType("bases")) {
			const { file: path, viewName: view } = leaf.getViewState().state ?? {};
			let board = this.boardOf(leaf) || new RegExp(`type: ${BOARD_VIEW}`).test(leaf.view.data ?? "");
			if (!board && leaf.isDeferred) {
				const file = this.app.vault.getFileByPath(path ?? "");
				const views = file ? this.viewsOf(await this.app.vault.cachedRead(file)) : [];
				board = (views.find(v => v.name === view) ?? views[0])?.type === BOARD_VIEW;
			}
			if (board) tabs.push({ leaf, path, view });
		}
		return tabs;
	}

	// The views a .base file describes.
	viewsOf(text) {
		try {
			const views = obsidian.parseYaml(text)?.views;
			return Array.isArray(views) ? views.filter(Boolean) : [];
		} catch {
			return []; // (not readable)
		}
	}

	// The board to show a label on: an open one, or else the first .base file with a board.
	async openBoard() {
		const open = (await this.boardTabs()).map(tab => tab.leaf);
		let leaf = open.find(l => l === this.app.workspace.getMostRecentLeaf()) ?? open[0];
		if (!leaf) {
			const file = await this.findBoardFile();
			if (!file) {
				new obsidian.Notice("No Keep board yet: run the command \"Create a Keep board\" first.");
				return null;
			}
			leaf = this.app.workspace.getLeaf(false);
			await leaf.openFile(file);
		}
		await leaf.loadIfDeferred?.();
		this.app.workspace.revealLeaf(leaf);
		for (let i = 0; i < 30 && !this.boardOf(leaf); i++) await sleep(100);
		return leaf;
	}

	// The .base file with a Keep board, preferring one named like "Board".
	async findBoardFile() {
		const bases = this.app.vault.getFiles().filter(f => f.extension === "base")
			.sort((a, b) => Number(/board/i.test(b.basename)) - Number(/board/i.test(a.basename)) || a.path.localeCompare(b.path));
		for (const f of bases) {
			if (new RegExp(`type: ${BOARD_VIEW}`).test(await this.app.vault.cachedRead(f))) return f;
		}
		return null;
	}

	// Show the board: an open one, or else the first .base file with a board (at start in
	// its own tab unless the current tab is empty; `into`: that empty tab). `tidy`: tabs that
	// show just the same (e.g. of notes opened with Ctrl+click before) become one.
	async showBoardHome(atStart, into = null, tidy = false) {
		const tabs = await this.boardTabs();
		const front = this.app.workspace.getMostRecentLeaf();
		// (At start not an archive from the background: a home screen shows the notes.)
		const open = (tabs.find(tab => tab.leaf === front) ?? tabs.find(tab => !/archiv/i.test(tab.view))
			?? (atStart ? null : tabs[0]))?.leaf;
		if (open && !into) {
			this.app.workspace.setActiveLeaf(open, { focus: false });
			this.app.workspace.revealLeaf(open);
			if (tidy) this.closeSameBoards(tabs, open);
			return;
		}
		const file = await this.findBoardFile();
		if (!file) return;
		if (open && into) {
			// A board is already open in another tab: show that one instead of the empty tab.
			into.detach();
			this.app.workspace.setActiveLeaf(open, { focus: false });
			this.app.workspace.revealLeaf(open);
			return;
		}
		const active = into ?? this.app.workspace.getMostRecentLeaf();
		const empty = active?.view?.getViewType?.() === "empty";
		const leaf = empty ? active : this.app.workspace.getLeaf("tab");
		await leaf.openFile(file);
		if (atStart) this.app.workspace.setActiveLeaf(leaf, { focus: false });
	}

	// Of the boards side by side in the same row of tabs that show the same, only one stays
	// (`keep`, or else the first). Not of pinned or linked tabs.
	closeSameBoards(tabs, keep) {
		const stay = tabs.filter(tab => tab.leaf === keep);
		for (const tab of tabs) {
			if (tab.leaf === keep) continue;
			const same = stay.some(other => other.leaf.parent === tab.leaf.parent && other.path === tab.path && other.view === tab.view);
			if (same && !tab.leaf.getViewState().pinned && !tab.leaf.group) tab.leaf.detach();
			else stay.push(tab);
		}
	}

	// From the side menu or a label on a note: "notes", "reminders", "archive" or "label:<name>".
	async showOnBoard(what) {
		const leaf = await this.openBoard();
		const controller = leaf?.view?.controller;
		if (!controller) return;
		const names = controller.getQueryViewNames?.() ?? [];
		const archive = names.find(n => /archiv/i.test(n));
		const main = names.find(n => n !== archive) ?? names[0];
		const view = what === "archive" ? archive : main;
		if (view && controller.viewName !== view) controller.selectView(view);
		this.activeLabel = what;
		await this.setFilter({
			tag: what.startsWith("label:") ? what.slice(6) : null,
			reminders: what === "reminders",
		});
		if (obsidian.Platform.isMobile) this.app.workspace.leftSplit?.collapse?.();
	}

	// The title shown for a note: its Keep title, its name, or none for the names Keep's
	// import and Obsidian give untitled notes ("2021-07-03 202024-633000 0000", "Untitled 2").
	titleOf(file) {
		const fm = this.frontmatterOf(file);
		const title = this.settings.keepTitles ? fm[TITLE_PROPERTY] : null;
		if (typeof title === "string" && title.trim()) return title.trim();
		if (title === "" || title === null && TITLE_PROPERTY in fm) return ""; // an untitled Keep note
		const name = file.basename.trim();
		return this.placeholderName(name) ? "" : name;
	}

	// A name Obsidian or Keep's import gives a note that has none ("Untitled 2",
	// "2021-07-03 202024-633000 0000"): not a name of its own.
	placeholderName(name) {
		name = name.trim();
		return /^\d{4}-\d\d-\d\d \d{6}-\d{6} \d{4}$/.test(name)
			|| /^(Untitled|Unbenannt|Sans titre|Sin título|Senza titolo|Naamloos)( \d+)?$/i.test(name);
	}

	// Until 2.5.26 a ticked item was moved to the end of the list, and where it had been was
	// remembered (settings.tickPlaces). An item ticked back then goes back to that place
	// when it's unticked, once; nothing is remembered any more (ticking moves nothing now).
	formerPlace(path, items, index) {
		const places = this.settings.tickPlaces;
		const item = items[index];
		const key = item.text.trim();
		if (item.checked || !path || !places?.[path] || !(key in places[path])) return items;
		const after = places[path][key];
		delete places[path][key];
		if (!Object.keys(places[path]).length) delete places[path];
		this.saveTickPlaces();
		const base = baseDepth(items);
		if (item.depth !== base) return items;
		const out = [...items];
		const moved = out.splice(index, descendantsEnd(items, index) - index);
		let at = 0;
		if (after !== null) {
			const anchor = out.findIndex(i => i.depth === base && !i.checked && i.text.trim() === after);
			if (anchor < 0) return items; // the item it was after is gone
			at = descendantsEnd(out, anchor);
		}
		out.splice(at, 0, ...moved);
		return out;
	}

	saveTickPlaces() {
		const places = this.settings.tickPlaces;
		const paths = Object.keys(places);
		for (const path of paths.slice(0, Math.max(0, paths.length - 300))) delete places[path];
		window.clearTimeout(this.tickPlacesTimer);
		this.tickPlacesTimer = window.setTimeout(() => void this.saveSharedSettings(), 1000);
	}

	// Tick or untick a checklist item from a card, like Keep: the same rules as in the
	// editor (sub-items along, the items it's under unticked; nothing moves).
	async tickInFile(file, bodyLine) {
		const unit = indentUnit(this.app);
		const s = this.settings;
		await this.editNote(file, text => {
			const front = text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
			const lines = text.split("\n");
			const n = front.split("\n").length - 1 + bodyLine + 1; // line number in the whole text
			const doc = { lines: lines.length, line: k => ({ text: lines[k - 1] }) };
			const block = findBlock(doc, n, unit);
			if (!block) return text;
			const items = block.items.map(item => ({ ...item }));
			const index = items.findIndex(item => item.line === n);
			if (index < 0) return text;
			const checked = !items[index].checked;
			const end = s.tickSubItems ? descendantsEnd(items, index) : index + 1;
			for (let i = index; i < end; i++) {
				items[i].checked = checked;
				items[i].mark = checked ? "x" : " ";
			}
			const top = s.tickSubItems && !checked ? untickParents(items, index) : index;
			const out = this.formerPlace(file.path, items, top).map(item => renderItem(item, unit)).join("\n");
			lines.splice(block.fromLine - 1, block.toLine - block.fromLine + 1, ...out.split("\n"));
			return lines.join("\n");
		});
	}

	// A card's menu (right-click, or hold on a phone): Keep's actions for a note.
	showCardMenu(file, event) {
		const note = { file };
		const menu = new obsidian.Menu();
		const pinned = this.isPinned(file);
		menu.addItem(item => item.setTitle(pinned ? "Unpin" : "Pin").setIcon(pinned ? PINNED_ICON : PIN_ICON).onClick(() => this.togglePin(note)));
		if (this.settings.reminders) menu.addItem(item => item.setTitle("Remind me").setIcon("bell").onClick(() => new ReminderModal(this, file).open()));
		if (this.settings.colorButton) menu.addItem(item => item.setTitle("Colour").setIcon("palette").onClick(() => this.showColorMenu(note, event)));
		const archived = this.isArchived(file);
		menu.addItem(item => item.setTitle(archived ? "Unarchive" : "Archive").setIcon(archived ? "archive-restore" : "archive")
			.onClick(() => void this.toggleArchive(note)));
		menu.addSeparator();
		this.addNoteItems(menu, file);
		menu.showAtMouseEvent(event);
	}

	labelsView() {
		const leaves = this.app.workspace.getLeavesOfType(LABELS_VIEW);
		const keep = leaves.find(leaf => leaf.view instanceof LabelsView) ?? leaves[0];
		leaves.filter(leaf => leaf !== keep).forEach(leaf => leaf.detach());
		// Not drawn yet while it's a tab in the background (it draws itself when shown).
		return keep?.view instanceof LabelsView ? keep.view : null;
	}

	// The ☰ button: open the side menu (the drawer on phones), or close it again.
	async toggleLabelsView() {
		const split = this.app.workspace.leftSplit;
		const leaf = this.app.workspace.getLeavesOfType(LABELS_VIEW)[0];
		const showing = leaf && split && !split.collapsed && leaf.getContainer?.() === split
			&& (leaf.view instanceof LabelsView) && leaf.view.containerEl.isShown?.();
		if (showing) split.collapse();
		else await this.openLabelsView(true);
	}

	async openLabelsView(reveal = true) {
		this.labelsView();
		let leaf = this.app.workspace.getLeavesOfType(LABELS_VIEW)[0];
		if (!leaf) {
			leaf = this.app.workspace.getLeftLeaf(false);
			await leaf.setViewState({ type: LABELS_VIEW, active: reveal });
		}
		if (reveal) this.app.workspace.revealLeaf(leaf);
	}

	// All labels in the vault, sorted.
	allLabels() {
		const labels = new Map();
		for (const file of this.app.vault.getMarkdownFiles()) {
			for (const name of this.labelsOf(file)) {
				if (name.toLowerCase() !== ARCHIVE_TAG && !labels.has(name.toLowerCase())) labels.set(name.toLowerCase(), name);
			}
		}
		return [...labels.values()].sort((a, b) => a.localeCompare(b));
	}

	// Add or remove a label (a tag in the note's properties).
	async setLabel(file, label, on) {
		await this.editProperties(file, fm => {
			const tags = (Array.isArray(fm.tags) ? fm.tags : typeof fm.tags === "string" ? fm.tags.split(/[,\s]+/) : [])
				.map(t => String(t).replace(/^#/, "")).filter(Boolean);
			const rest = tags.filter(t => t.toLowerCase() !== label.toLowerCase());
			if (on) rest.push(label);
			if (rest.length) fm.tags = rest;
			else delete fm.tags;
		});
		if (!on) {
			// The label may also be written in the text (#label): remove it there too.
			const escaped = label.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
			const tag = new RegExp(`(^|[ \\t])#${escaped}(?=\\s|$)`, "gi");
			await this.editNote(file, text => {
				const start = text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
				return start + text.slice(start.length).split("\n").flatMap(line => {
					if (!line.match(tag)) return [line];
					const rest = line.replace(tag, "$1").trimEnd();
					return rest.trim() ? [rest] : [];
				}).join("\n");
			});
		}
	}

	// The notes with a label.
	notesWithLabel(label) {
		const lower = label.toLowerCase();
		return this.app.vault.getMarkdownFiles().filter(file => this.labelsOf(file).some(l => l.toLowerCase() === lower));
	}

	// Keep's "Edit labels": rename a label in every note that has it, or delete it from
	// them (to = null). The notes themselves stay.
	async editLabel(from, to) {
		const lower = from.toLowerCase();
		for (const file of this.notesWithLabel(from)) {
			if (to === null) {
				await this.setLabel(file, from, false);
				continue;
			}
			await this.editProperties(file, fm => {
				for (const key of ["tags", "tag"]) {
					const value = fm[key];
					if (value === undefined || value === null) continue;
					const tags = (Array.isArray(value) ? value : String(value).split(/[,\s]+/))
						.map(t => String(t).replace(/^#/, "")).filter(Boolean);
					if (!tags.some(t => t.toLowerCase() === lower)) continue;
					const out = [];
					for (const t of tags.map(t => (t.toLowerCase() === lower ? to : t))) {
						if (!out.some(o => o.toLowerCase() === t.toLowerCase())) out.push(t);
					}
					fm[key] = out;
				}
			});
		}
		// The board showing this label follows it.
		if (this.activeLabel?.toLowerCase() === `label:${lower}`) {
			this.activeLabel = to === null ? "notes" : `label:${to}`;
			await this.setFilter({ tag: to });
		}
	}

	// Keep's "Show checkboxes" / "Hide checkboxes": turn the note's lines into a checklist or back.
	async setCheckboxes(file, on) {
		await this.editNote(file, text => {
			const start = text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
			const lines = text.slice(start.length).split("\n").map(line => {
				if (on) {
					if (!line.trim() || TASK_RE.test(line)) return line;
					const m = /^([ \t]*)(?:[-*+] )?(.*)$/.exec(line);
					return `${m[1]}- [ ] ${m[2]}`;
				}
				const m = TASK_RE.exec(line);
				return m ? `${m[1]}${m[4] ?? ""}` : line;
			});
			return start + lines.join("\n");
		});
	}

	hasCheckboxes(file) {
		return (this.app.metadataCache.getFileCache(file)?.listItems ?? []).some(item => item.task !== undefined);
	}

	// A board listener that is removed again when the plugin unloads.
	listenOn(el, type, handler, options) {
		el.addEventListener(type, handler, options);
		this.boardListeners.push(() => el.removeEventListener(type, handler, options));
	}

	// A card being dragged: a copy of it follows the pointer, the card under the
	// pointer is highlighted, and dropping returns that card's note.
	cardDrag(container, card, x, y) {
		const rect = card.getBoundingClientRect();
		const grab = { x: x - rect.left, y: y - rect.top };
		const ghost = card.cloneNode(true);
		ghost.removeAttribute("data-path"); // never a drop target
		ghost.removeAttribute("style"); // drop the board's own positioning
		ghost.className = card.className;
		ghost.removeClass("fkm-lifted", "fkm-dragging", "fkm-drop-target");
		ghost.addClass("fkm-drag-ghost");
		ghost.style.width = `${rect.width}px`;
		ghost.style.height = `${rect.height}px`;
		document.body.appendChild(ghost);
		document.body.addClass("fkm-card-drag-active"); // no text selection while dragging
		card.removeClass("fkm-lifted");
		card.addClass("fkm-dragging");
		let over = null;
		let last = { x, y };
		const findTarget = () => {
			const target = document.elementFromPoint(last.x, last.y)?.closest?.(".fkm-card[data-path]") ?? null;
			if (target !== over) {
				over?.removeClass("fkm-drop-target");
				over = target && target !== card ? target : null;
				over?.addClass("fkm-drop-target");
			}
		};
		const autoScroll = edgeAutoScroll(container, findTarget);
		const drag = {
			move: (px, py) => {
				last = { x: px, y: py };
				ghost.style.transform = `translate(${px - grab.x}px, ${py - grab.y}px) rotate(2deg)`;
				findTarget();
				autoScroll.update(py);
			},
			end: () => {
				autoScroll.stop();
				this.cardLetGo = { path: card.getAttribute("data-path"), rect: ghost.getBoundingClientRect(), at: Date.now() };
				ghost.remove();
				document.body.removeClass("fkm-card-drag-active");
				card.removeClass("fkm-dragging");
				over?.removeClass("fkm-drop-target");
				return over?.getAttribute("data-path") ?? null;
			},
		};
		drag.move(x, y);
		return drag;
	}

	// Mouse: press on a card and move it a little to start dragging; a click
	// without moving still opens the note.
	wireMouseDrag(container) {
		const THRESHOLD = 6;
		let pressed = null; // { card, x, y }
		let drag = null;
		let swallowClick = false;
		const onMove = event => {
			if (!pressed) return;
			if (!drag) {
				if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < THRESHOLD) return;
				drag = this.cardDrag(container, pressed.card, event.clientX, event.clientY);
			}
			event.preventDefault();
			drag.move(event.clientX, event.clientY);
		};
		const onUp = () => {
			document.removeEventListener("pointermove", onMove, true);
			document.removeEventListener("pointerup", onUp, true);
			if (drag) {
				const from = pressed.card.getAttribute("data-path");
				const target = drag.end();
				swallowClick = true; // the click that follows a drag must not open the note
				setTimeout(() => { swallowClick = false; }, 0);
				if (target && target !== from) void this.moveNote(from, target);
			}
			pressed = null;
			drag = null;
		};
		this.listenOn(container, "pointerdown", event => {
			if (event.pointerType !== "mouse" || event.button !== 0) return;
			const card = event.target?.closest?.(".fkm-card[data-path]");
			if (!card || event.target.closest("a, button, input, .fkm-card-actions, .fkm-card-pin")) return;
			pressed = { card, x: event.clientX, y: event.clientY };
			document.addEventListener("pointermove", onMove, true);
			document.addEventListener("pointerup", onUp, true);
		});
		this.listenOn(container, "click", event => {
			if (!swallowClick) return;
			event.preventDefault();
			event.stopPropagation();
		}, { capture: true });
		// Cards must not start the browser's own drag (images, selected text).
		this.listenOn(container, "dragstart", event => {
			if (pressed) event.preventDefault();
		}, { capture: true });
	}

	// Touch: hold a card, then drag it. Holding and letting go without moving opens
	// the card's menu (Pin, Change colour, Delete); a quick swipe still scrolls.
	wireTouchDrag(container) {
		const HOLD_MS = 350;
		const TOLERANCE = 10;
		let card = null;
		let start = null;
		let timer = null;
		let armed = false;
		let drag = null;
		let replayingMenu = false;
		const reset = () => {
			clearTimeout(timer);
			timer = null;
			card?.removeClass("fkm-lifted");
			drag?.end();
			drag = null;
			card = null;
			start = null;
			armed = false;
		};

		this.listenOn(container, "touchstart", event => {
			reset();
			if (event.touches.length !== 1) return;
			const touched = event.target?.closest?.(".fkm-card[data-path]");
			if (touched && event.target.closest("input, .fkm-card-actions")) return;
			if (!touched) return;
			card = touched;
			start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
			timer = setTimeout(() => {
				armed = true;
				card?.addClass("fkm-lifted");
			}, HOLD_MS);
		}, { passive: true });

		this.listenOn(container, "touchmove", event => {
			if (!card) return;
			const touch = event.touches[0];
			if (!armed) {
				// Moved before the hold finished: it's a scroll, not a drag.
				if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TOLERANCE) reset();
				return;
			}
			event.preventDefault(); // stop the board scrolling under the finger
			if (!drag) drag = this.cardDrag(container, card, touch.clientX, touch.clientY);
			drag.move(touch.clientX, touch.clientY);
		}, { passive: false });

		this.listenOn(container, "touchend", event => {
			if (!card) return;
			const held = card;
			const from = held.getAttribute("data-path");
			const at = start;
			if (drag) {
				event.preventDefault(); // no tap on the card after a drag
				const target = drag.end();
				drag = null;
				reset();
				if (target && target !== from) void this.moveNote(from, target);
			} else if (armed) {
				// Held without moving: open the card's usual menu.
				event.preventDefault();
				reset();
				replayingMenu = true;
				held.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
				replayingMenu = false;
			} else {
				reset();
			}
		}, { passive: false });

		this.listenOn(container, "touchcancel", reset);

		// While a card is held, keep the system's own long-press menu away;
		// the card menu is shown on release instead.
		this.listenOn(container, "contextmenu", event => {
			if (replayingMenu || !card) return;
			event.preventDefault();
			event.stopPropagation();
		}, { capture: true });
	}

	// The board sorts by keep_order, or the creation time for notes without one. A moved note gets a value between the target and the
	// target's neighbour on the far side, so it lands in the target's place.
	boardOrder(file) {
		const value = Number(this.frontmatterOf(file)[ORDER_PROPERTY]);
		return value ? value : file.stat.ctime;
	}

	async moveNote(fromPath, targetPath) {
		const from = this.app.vault.getAbstractFileByPath(fromPath);
		const target = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(from instanceof obsidian.TFile) || !(target instanceof obsidian.TFile)) return;
		const pinned = this.isPinned(target);
		if (this.isPinned(from) !== pinned) {
			new obsidian.Notice("Use the pin to move a note between Pinned and Others.");
			return;
		}
		const list = this.app.vault.getMarkdownFiles()
			.filter(f => f !== from && this.isPinned(f) === pinned)
			.map(f => ({ file: f, order: this.boardOrder(f) }))
			.sort((a, b) => b.order - a.order);
		const index = list.findIndex(item => item.file === target);
		if (index < 0) return;
		const targetOrder = list[index].order;
		const movingDown = this.boardOrder(from) > targetOrder;
		const neighbour = movingDown ? list[index + 1] : list[index - 1];
		const value = neighbour ? (targetOrder + neighbour.order) / 2 : targetOrder + (movingDown ? -1000 : 1000);
		if (value === targetOrder || value === neighbour?.order) {
			new obsidian.Notice("Couldn't place the note there.");
			return;
		}
		this.cardsMove();
		await this.editProperties(from, fm => {
			fm[ORDER_PROPERTY] = value;
		});
	}

	// A change is about to move cards: for a moment the boards show them gliding there.
	cardsMove() {
		this.cardsMoveUntil = Date.now() + 1500;
	}

	// ----- importing from Google Keep ---------------------------------------------------------
	// Two sources: the export of tools/keep_export.py (everything, with the order of the
	// notes and checklist sub-items), or Google Takeout (no order, no sub-items).
	// `source.files`: [{ path, name, text(), bytes() }] of the chosen folder.

	readKeepSource(source) {
		const json = source.files.filter(f => f.name.endsWith(".json"));
		const full = json.find(f => f.name === "notes.json");
		return { kind: full ? "export" : json.length ? "takeout" : null, full, json };
	}

	async loadKeepNotes(source) {
		const { kind, full, json } = this.readKeepSource(source);
		if (kind === "export") {
			const data = JSON.parse(await full.text());
			if (data.format !== "full-keep-mode-export") throw new Error("notes.json isn't a Full Keep Mode export.");
			// Keep's formatting (bold, headings...) is only in Takeout: with a Takeout export in
			// the same folder, each text gets its formatting from there.
			const formatted = new Map(); // plain text -> Takeout's HTML of it
			for (const file of json) {
				if (file === full) continue;
				try {
					const t = JSON.parse(await file.text());
					if (t.textContent && t.textContentHtml) formatted.set(t.textContent, t.textContentHtml);
					for (const i of t.listContent ?? []) if (i.text && i.textHtml) formatted.set(i.text, i.textHtml);
				} catch {
					// not a Keep note
				}
			}
			const withHtml = item => ({ ...item, html: formatted.get(item.text) ?? null, children: (item.children ?? []).map(withHtml) });
			return { kind, notes: data.notes.map(n => ({ ...n, html: formatted.get(n.text) ?? null, items: (n.items ?? []).map(withHtml) })) };
		}
		if (kind !== "takeout") throw new Error("No Keep notes found in that folder.");
		const usec = value => (value ? new Date(Number(value) / 1000).toISOString() : null);
		const notes = [];
		for (const file of json) {
			let t;
			try {
				t = JSON.parse(await file.text());
			} catch {
				continue;
			}
			// A Keep note (older exports have no creation time).
			if (!("isTrashed" in t) || !("createdTimestampUsec" in t || "userEditedTimestampUsec" in t)) continue;
			notes.push({
				title: t.title ?? "",
				type: t.listContent ? "list" : "note",
				text: t.textContent ?? "",
				html: t.textContentHtml ?? null,
				items: (t.listContent ?? []).map(i => ({ text: i.text ?? "", html: i.textHtml ?? null, checked: !!i.isChecked, children: [] })),
				color: String(t.color ?? "DEFAULT").toUpperCase(),
				pinned: !!t.isPinned,
				archived: !!t.isArchived,
				trashed: !!t.isTrashed,
				order: Math.round(Number(t.createdTimestampUsec ?? t.userEditedTimestampUsec ?? 0) / 1000), // Takeout has no order: newest first
				labels: (t.labels ?? []).map(l => l.name).filter(Boolean),
				created: usec(t.createdTimestampUsec),
				edited: usec(t.userEditedTimestampUsec),
				links: [],
				media: (t.attachments ?? []).map(a => a.filePath).filter(Boolean),
			});
		}
		return { kind, notes };
	}

	// A Keep note as Markdown with Full Keep Mode's properties.
	keepMarkdown(note, name, embeds) {
		const unit = indentUnit(this.app);
		const yaml = value => JSON.stringify(value);
		const front = [];
		const title = (note.title ?? "").trim();
		if (title !== name) front.push(`${TITLE_PROPERTY}: ${yaml(title)}`); // "" = no title, like in Keep
		if (note.order) front.push(`${ORDER_PROPERTY}: ${note.order}`);
		const color = KEEP_COLORS[note.color];
		if (color) front.push(`${COLOR_PROPERTY}: ${color}`);
		if (note.pinned && !note.archived) front.push(`${PIN_PROPERTY}: true`);
		if (note.archived) front.push(`${ARCHIVE_PROPERTY}: true`);
		const labels = [...new Set((note.labels ?? []).map(l => LabelModal.cleanName(l)).filter(Boolean))];
		if (labels.length) front.push("tags:", ...labels.map(l => `  - ${yaml(l)}`));
		const stamp = iso => (iso ? String(iso).replace(/\.\d+Z?$|Z$/, "") : null);
		if (note.created) front.push(`${CREATED_PROPERTY}: ${stamp(note.created)}`);
		if (note.edited) front.push(`keep_updated: ${stamp(note.edited)}`);
		if (note.serverId) front.push(`keep_url: ${yaml(`https://keep.google.com/#NOTE/${note.serverId}`)}`);

		const body = [...embeds];
		if (note.type === "list") {
			// Keep's items with their sub-items, ticked ones moved down like the plugin
			// does. Keep shows two levels, also where its data nests deeper.
			const items = [];
			const add = (item, depth) => {
				const [first, ...rest] = String(item.text ?? "").split("\n");
				const indent = unit.useTab ? "\t".repeat(depth) : " ".repeat(unit.tabSize * depth);
				const inner = unit.useTab ? "\t".repeat(depth + 1) : " ".repeat(unit.tabSize * (depth + 1));
				items.push({
					indent, depth, origDepth: depth, bullet: "-", mark: item.checked ? "x" : " ", checked: !!item.checked,
					text: first, extra: rest.map(line => inner + line),
				});
				for (const child of item.children ?? []) add(child, Math.min(depth + 1, 1));
			};
			for (const item of note.items ?? []) add(item, 0);
			if (items.length) body.push(items.map(item => renderItem(item, unit)).join("\n"));
		} else if (note.text) {
			body.push(note.text);
		}
		return (front.length ? `---\n${front.join("\n")}\n---\n` : "") + body.join("\n") + "\n";
	}

	// The note's file name: its title, else the start of its text.
	keepFileName(note, taken) {
		const firstLine = (note.text || note.items?.[0]?.text || "").split("\n")[0];
		// (A name cut short: the full title stays the note's Keep title, see keepMarkdown.)
		const base = this.nameFor((note.title ?? "").trim()) || this.nameFor(this.safeName(firstLine).slice(0, 40)) || "Untitled";
		let name = base;
		for (let i = 2; taken(name); i++) name = `${base} ${i}`;
		return name;
	}

	async importKeep(source, folderName, report = () => {}) {
		this.importing = true;
		try {
			const result = await this.importKeepNotes(source, folderName, report);
			if (result.imported > 0) {
				this.settings.importedAt = Date.now();
				await this.saveSharedSettings();
			}
			return result;
		} finally {
			this.importing = false;
			if (this.boardsWaiting) {
				this.boardsWaiting = false;
				this.boards.forEach(board => board.renderSoon());
			}
		}
	}

	async importKeepNotes(source, folderName, report) {
		const { kind, notes } = await this.loadKeepNotes(source);
		const folder = obsidian.normalizePath(folderName || "Keep");
		if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		const byName = new Map(source.files.map(f => [f.name, f]));
		// Takeout sometimes names an image ".jpeg" where its note says ".jpg" (or the other way).
		const stem = name => name.replace(/\.[^.]+$/, "").toLowerCase();
		const byStem = new Map(source.files.filter(f => !f.name.endsWith(".json")).map(f => [stem(f.name), f]));
		const result = { kind, imported: 0, skipped: 0, files: 0, missingFiles: 0, subItems: 0 };
		// First the names of all notes, so links between Keep notes become Obsidian links.
		const names = new Map(); // note -> file name
		const taken = new Set();
		for (const note of notes) {
			if (note.trashed) continue;
			const name = this.keepFileName(note, n => taken.has(n.toLowerCase()) || !!this.app.vault.getAbstractFileByPath(`${folder}/${n}.md`));
			taken.add(name.toLowerCase());
			names.set(note, name);
		}
		const byKeepId = new Map();
		for (const [note, name] of names) {
			if (note.id) byKeepId.set(note.id, name);
			if (note.serverId) byKeepId.set(note.serverId, name);
		}
		const linkNotes = text => String(text ?? "").replace(/https:\/\/keep\.google\.com\/(?:u\/\d+\/)?#(?:NOTE|LIST)\/([\w.-]+)/g,
			(url, id) => (byKeepId.has(id) ? `[[${byKeepId.get(id)}]]` : url));
		// Keep's text as Markdown that looks like it did in Keep, with its links to other
		// notes as Obsidian links.
		const markdown = (text, html) => linkNotes(keepHtmlToMarkdown(html, text) ?? keepTextToMarkdown(text));
		const withLinks = note => ({
			...note,
			text: markdown(note.text, note.html),
			items: (note.items ?? []).map(function fix(item) {
				return { ...item, text: markdown(item.text, item.html), children: (item.children ?? []).map(fix) };
			}),
		});

		let done = 0;
		for (const original of notes) {
			done++;
			if (original.trashed) {
				result.skipped++;
				continue;
			}
			const note = withLinks(original);
			const name = names.get(original);
			const notePath = `${folder}/${name}.md`;
			const embeds = [];
			for (const mediaName of note.media ?? []) {
				const wanted = String(mediaName).split("/").pop();
				const file = byName.get(wanted) ?? byStem.get(stem(wanted));
				if (!file) {
					result.missingFiles++;
					continue;
				}
				const path = await this.app.fileManager.getAvailablePathForAttachment(file.name, notePath);
				const created = await this.app.vault.createBinary(path, await file.bytes());
				embeds.push("!" + this.app.fileManager.generateMarkdownLink(created, notePath));
				result.files++;
			}
			const markdown = this.keepMarkdown(note, name, embeds);
			// The note's "Edited" date is Keep's.
			const edited = note.edited ? new Date(note.edited).getTime() : NaN;
			await this.app.vault.create(notePath, markdown, isNaN(edited) ? undefined : { mtime: edited });
			result.imported++;
			result.subItems += (note.items ?? []).reduce((sum, item) => sum + (item.children?.length ?? 0), 0);
			if (done % 20 === 0) report(`${done} of ${notes.length} notes…`);
		}
		return result;
	}

	// ----- new notes and the board command ---------------------------------------------------

	// A new note in the Keep pop-up. `list`: it starts as a checklist; `tag`: it gets that
	// label (a note taken while the board shows a label, like in Keep).
	async newNote({ list = false, tag = null } = {}) {
		const parent = this.app.fileManager.getNewFileParent("");
		const content = (tag ? `---\ntags:\n  - ${JSON.stringify(tag)}\n---\n` : "") + (list ? "- [ ] " : "");
		// Obsidian's own "Untitled" (in the app's language), where available.
		const file = typeof this.app.fileManager.createNewMarkdownFile === "function"
			? await this.app.fileManager.createNewMarkdownFile(parent, undefined, content)
			: await this.app.vault.create(obsidian.normalizePath(`${parent.path}/Untitled ${Date.now()}.md`), content);
		new NoteModal(this, file, { isNew: true, initial: content, boardLeaf: this.activeBoardLeaf() }).open();
	}

	// ----- notes a link can't find -------------------------------------------------------------
	// Obsidian finds a link's note by its name, ignoring spaces at the start and end of the
	// link. A note whose file name starts or ends with a space (other Keep importers make
	// such names from titles like "Budget 2024 "), or whose name differs from the link only
	// in its spacing or in how an accented letter is stored (phones store "ö" differently),
	// can't be found that way - and a click on the link makes Obsidian create a new, EMPTY
	// note with the link's name: the note seems to have lost its text. A link that Obsidian
	// can't resolve but that means one existing note opens that note.
	static nameKey(name) {
		return String(name).normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
	}

	noteForLink(linktext, sourcePath) {
		const linkpath = obsidian.getLinkpath(String(linktext ?? ""));
		if (!linkpath.trim() || this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)) return null;
		const name = linkpath.split("/").pop().replace(/\.md$/i, "");
		const key = FullKeepModePlugin.nameKey(name);
		const found = this.app.vault.getMarkdownFiles().filter(f => FullKeepModePlugin.nameKey(f.basename) === key);
		if (!found.length) {
			// A "#" or "^" in the note's name: Obsidian reads it as a heading or block of a note.
			const whole = FullKeepModePlugin.nameKey(String(linktext).split("|")[0]);
			const named = this.app.vault.getMarkdownFiles().filter(f => FullKeepModePlugin.nameKey(f.basename) === whole);
			if (named.length === 1) return named[0];
			// A note's title (its file's name can differ): the note with it.
			const titled = this.settings.keepTitles ? this.app.vault.getMarkdownFiles().filter(f => FullKeepModePlugin.nameKey(this.titleOf(f)) === whole) : [];
			return titled.length === 1 ? titled[0] : null;
		}
		// Several: the one in the folder the link names, else next to the note with the link.
		const folder = linkpath.includes("/") ? FullKeepModePlugin.nameKey(linkpath.slice(0, linkpath.lastIndexOf("/"))) : null;
		const source = sourcePath?.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
		return found.find(f => folder !== null && FullKeepModePlugin.nameKey(f.parent?.path ?? "") === folder)
			?? found.find(f => (f.parent?.path ?? "") === source) ?? found[0];
	}

	// What a link to a note shows: the note's title, like everywhere else (the name written in
	// the link is the file's, which can't hold every character of it). Null: the link shows
	// what's written (no such note, no title, a heading or block of a note, the same words).
	linkTitle(linktext, sourcePath) {
		linktext = String(linktext ?? "").trim();
		if (!this.settings.keepTitles || !linktext || /[#^|]/.test(linktext)) return null;
		const file = this.app.metadataCache.getFirstLinkpathDest(obsidian.getLinkpath(linktext), sourcePath ?? "") ?? this.noteForLink(linktext, sourcePath);
		if (!(file instanceof obsidian.TFile) || file.extension !== "md") return null;
		const title = this.titleOf(file);
		return title && title !== linktext ? title : null;
	}

	// Titles changed (or notes renamed): links and cards that show them are drawn again.
	watchTitles() {
		this.titlesVersion = 0;
		const seen = new Map();
		const known = new WeakMap(); // (file -> its title as Obsidian last read it)
		const check = file => {
			if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
			const title = this.titleOf(file);
			const cached = !!this.app.metadataCache.getFileCache(file);
			// (Not when Obsidian has only now read the note: its title was that before.)
			if (this.followTimers?.has(file) || known.has(file) && known.get(file) !== title && title) this.nameFollowsSoon(file);
			if (cached) known.set(file, title);
			if (seen.has(file.path) && seen.get(file.path) !== title) {
				this.titlesVersion++;
				window.clearTimeout(this.titlesTimer);
				this.titlesTimer = window.setTimeout(() => {
					this.refreshEditors();
					this.boards.forEach(board => board.renderSoon());
					this.app.workspace.iterateAllLeaves(leaf => leaf.updateHeader?.()); // (tabs, the window's title)
				}, 300);
			}
			seen.set(file.path, title);
		};
		this.app.workspace.onLayoutReady(() => this.app.vault.getMarkdownFiles().forEach(file => {
			seen.set(file.path, this.titleOf(file));
			if (this.app.metadataCache.getFileCache(file)) known.set(file, this.titleOf(file));
		}));
		this.app.workspace.onLayoutReady(() => this.resumeFollows());
		this.register(() => this.followTimers?.forEach(timer => window.clearTimeout(timer)));
		this.registerEvent(this.app.metadataCache.on("changed", check));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			if (!seen.has(oldPath)) return;
			seen.delete(oldPath);
			seen.set(file.path, "\u0000"); // (links that named it lead elsewhere now: draw them again)
			check(file);
		}));
	}

	// Ctrl/Cmd+click on a card or on a link in a pop-up, like in Keep's website: the board in
	// a new tab (or a split), with the note open over it.
	async openOnNewBoard(file, where = "tab", boardLeaf = null) {
		let state = boardLeaf?.getViewState?.();
		if (state?.type !== "bases") {
			const board = await this.findBoardFile();
			if (!board) return;
			state = { type: "bases", state: { file: board.path } };
		}
		const leaf = this.app.workspace.getLeaf(where === "split" ? "split" : "tab");
		const focus = where === "split" || this.app.vault.getConfig("focusNewTab") !== false;
		await leaf.setViewState({ ...state, active: focus });
		await leaf.loadIfDeferred?.(); // a tab in the background is otherwise only set up when shown
		if (focus) this.app.workspace.setActiveLeaf(leaf, { focus: true });
		for (let i = 0; i < 50 && !this.boardOf(leaf); i++) await sleep(50);
		if (this.boardOf(leaf)) new NoteModal(this, file, { boardLeaf: leaf }).open();
	}

	// A note over its board (e.g. from a reminder), so the board is right behind it.
	async openNoteOnBoard(file) {
		const leaf = await this.openBoard();
		if (leaf) new NoteModal(this, file, { boardLeaf: leaf }).open();
		else await this.app.workspace.getLeaf(false).openFile(file);
	}

	// The board tab in front, if the front tab shows a board.
	activeBoardLeaf() {
		const leaf = this.app.workspace.getMostRecentLeaf();
		return leaf?.view?.containerEl?.querySelector(".fkm-board") ? leaf : null;
	}

	// ----- the notes used most (on this device) -----------------------------------------------
	// Their cards stay drawn and the first few are ready to open, wherever they are on the
	// board. How often a note was opened fades with time: two weeks later it counts half.
	// Kept on the device only (each has its own favourites, and nothing to sync).

	loadUses() {
		this.uses = new Map(); // path -> [how often (as of then), when last]
		const known = this.app.loadLocalStorage?.(USES_KEY);
		for (const [path, use] of Object.entries(known && typeof known === "object" ? known : {})) {
			if (Array.isArray(use) && use.every(Number.isFinite) && use.length === 2) this.uses.set(path, use);
		}
		this.usesVersion = 0;
		this.app.workspace.onLayoutReady(() => {
			if (!this._loaded) return; // turned off (reloaded or updated) in the meantime
			this.registerEvent(this.app.workspace.on("file-open", file => this.countUse(file)));
		});
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			const use = this.uses.get(oldPath);
			if (!use) return;
			this.uses.delete(oldPath);
			this.uses.set(file.path, use);
			this.saveUses();
		}));
		this.registerEvent(this.app.vault.on("delete", file => {
			if (this.uses.delete(file.path)) this.saveUses();
		}));
	}

	saveUses() {
		this.usesVersion++;
		this.app.saveLocalStorage?.(USES_KEY, this.uses.size ? Object.fromEntries(this.uses) : null);
	}

	usedNow(path, now = Date.now()) {
		const [often, when] = this.uses.get(path) ?? [0, now];
		return often * 0.5 ** (Math.max(0, now - when) / USES_HALF);
	}

	// A note was opened (the same one again within a minute is still the same visit).
	countUse(file) {
		if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
		const now = Date.now();
		const same = this.lastUse?.path === file.path && now - this.lastUse.at < 60000;
		this.lastUse = { path: file.path, at: now };
		if (same) return;
		this.uses.set(file.path, [this.usedNow(file.path, now) + 1, now]);
		if (this.uses.size > USES_KEPT) {
			const least = [...this.uses.keys()].filter(path => path !== file.path).sort((a, b) => this.usedNow(a, now) - this.usedNow(b, now))[0];
			this.uses.delete(least);
		}
		this.saveUses();
	}

	// The notes used most, of those `which` allows.
	mostUsed(count, which) {
		const now = Date.now();
		return [...this.uses.keys()].map(path => this.app.vault.getAbstractFileByPath(path))
			.filter(file => file instanceof obsidian.TFile && which(file))
			.sort((a, b) => this.usedNow(b.path, now) - this.usedNow(a.path, now))
			.slice(0, count);
	}

	// ----- the pop-up's editors: the notes on screen are ready before they're tapped -----------
	// Opening a note spends nearly all its time loading the note into an editor. So the
	// notes whose cards are on screen are loaded beforehand, out of sight, one by one while
	// the board sits idle; a tapped card's note then only has to be shown. A loaded editor
	// follows changes to its note like any open note (and loading writes nothing).
	// After them the few notes used most, wherever their cards are. While a note is open: the
	// notes it links to, in the editors that were used longest ago (never more editors for it).

	popupPoolSize() {
		return (obsidian.Platform.isPhone ? 8 : 12) + MOST_USED_READY;
	}

	// The notes to have ready on this board.
	notesToLoad(board) {
		const seen = board.visibleFiles().slice(0, this.popupPoolSize() - MOST_USED_READY);
		return [...new Set([...seen, ...this.mostUsed(MOST_USED_READY, file => board.cards?.has(file))])];
	}

	// The pop-up's editor with `file` in it: the one that already has it (waiting if it's
	// being loaded right now), else a free one (the one used longest ago) or a new one.
	async takePopupLeaf(file) {
		const pool = (this.popupPool ??= []);
		const entry = pool.find(e => !e.busy && e.file === file)
			?? pool.filter(e => !e.busy && !e.loading).sort((a, b) => a.used - b.used)[0]
			?? this.newPopupEntry();
		entry.busy = true;
		entry.used = Date.now();
		try {
			if (entry.loading) await entry.loading.catch(() => {});
			if (entry.leaf.view?.file !== file) await this.loadInto(entry, file);
		} catch (err) {
			entry.busy = false;
			throw err;
		}
		return entry.leaf;
	}

	newPopupEntry() {
		const WorkspaceLeaf = (this.app.workspace.getMostRecentLeaf() ?? this.app.workspace.getLeaf(false)).constructor;
		const entry = { leaf: new WorkspaceLeaf(this.app), file: null, busy: false, loading: null, used: 0 };
		// The editor shows note after note; Obsidian's own back and forward (its arrows, the
		// mouse's back button, Alt+Left) would bring back whichever note it showed before.
		// Back goes where the pop-up's back goes: the note a link came from, else the board.
		const history = entry.leaf.history;
		if (history) {
			history.back = () => [...(this.openNotes ?? [])].find(m => m.leaf === entry.leaf)?.close();
			history.forward = () => {};
		}
		(this.popupPool ??= []).push(entry);
		this.parkPopupLeaf(entry.leaf);
		return entry;
	}

	async loadInto(entry, file) {
		entry.file = file;
		entry.read = false;
		const loading = entry.leaf.openFile(file, { state: { mode: "source" } });
		entry.loading = loading;
		try {
			await loading;
		} finally {
			if (entry.loading === loading) entry.loading = null;
			forgetHistory(entry.leaf);
		}
	}

	// Out of sight (and not drawn) until its pop-up appears.
	parkPopupLeaf(leaf) {
		if (!this.popupHolder) this.popupHolder = document.body.createDiv({ cls: "fkm-popup-holder" });
		if (leaf.containerEl.parentElement !== this.popupHolder) this.popupHolder.appendChild(leaf.containerEl);
		leaf.containerEl.removeClass("fkm-waiting");
		leaf.containerEl.inert = false;
	}

	// Back from a closed pop-up: saved right away, and kept ready for the next time. (`popup`: it's
	// still open, with another note in front now.)
	returnPopupLeaf(leaf, popup = null) {
		if (leaf.containerEl.contains(document.activeElement)) document.activeElement.blur();
		const entry = this.popupPool?.find(e => e.leaf === leaf);
		if (!entry) {
			leaf.detach();
			return;
		}
		void leaf.view?.save?.();
		if (popup) popup.keepBehind(leaf);
		else this.parkPopupLeaf(leaf);
		entry.busy = false;
		entry.read = true;
		entry.file = leaf.view?.file ?? null; // links may have led to another note
		entry.used = Date.now();
		this.trimPopupPool();
	}

	// No more editors than the pool's size: the ones used longest ago go.
	trimPopupPool(keep = []) {
		const pool = this.popupPool ?? [];
		const spare = pool.filter(e => !e.busy && !e.loading && !keep.includes(e.file)).sort((a, b) => a.used - b.used);
		while (pool.length > this.popupPoolSize() && spare.length) {
			const entry = spare.shift();
			pool.splice(pool.indexOf(entry), 1);
			entry.leaf.detach();
		}
	}

	// Load the next note on screen soon, once the board has been left alone for a moment
	// (a note loading while you scroll or tap would make the board stutter).
	preloadSoon(delay = 500) {
		window.clearTimeout(this.preloadTimer);
		this.preloadTimer = window.setTimeout(() => void this.preloadStep(), delay);
	}

	async preloadStep() {
		if (!this._loaded || this.preloading || this.importing) return;
		const note = [...(this.openNotes ?? [])].find(m => m.containerEl.isConnected && !m.containerEl.hasClass("fkm-hidden"));
		const board = this.openNotes?.size ? null : [...this.boards].find(b => b.boardEl.isShown());
		if (!note && !board) return;
		// (With the cursor in the note, a longer pause: nothing may hold up the typing.)
		if (Date.now() - (this.lastInput ?? 0) < (note?.leaf?.view?.editor?.cm?.hasFocus ? 1500 : 450)) {
			this.preloadSoon();
			return;
		}
		const files = note ? note.linkedNotes().slice(0, obsidian.Platform.isPhone ? LINKED_READY.phone : LINKED_READY.computer) : this.notesToLoad(board);
		const pool = (this.popupPool ??= []);
		// What a linked note doesn't take the place of: the notes on the way back, and the ones used most.
		const stay = note ? [...note.history.slice(-2), ...this.mostUsed(MOST_USED_READY, file => pool.some(e => e.file === file))] : [];
		const has = (entry, file) => entry.file === file && !entry.loading && entry.leaf.view?.file === file;
		if (note) {
			// The ones that are loaded are laid out behind the note, one at a time; the ones it no longer
			// links to go.
			const behind = pool.filter(e => !e.busy && e.leaf.containerEl.parentElement === note.contentEl);
			for (const e of behind) if (!e.loading && !files.includes(e.file) && !stay.includes(e.file)) this.parkPopupLeaf(e.leaf);
			const ready = pool.find(e => !e.busy && !behind.includes(e) && files.some(f => has(e, f)));
			if (ready) {
				note.keepBehind(ready.leaf, true);
				this.preloadSoon(obsidian.Platform.isPhone ? 150 : 50);
				return;
			}
		}
		const next = files.find(f => !pool.some(e => has(e, f) || e.loading && e.file === f));
		if (!next) return;
		const room = Math.max(this.popupPoolSize() - MOST_USED_READY, files.length);
		let entry = pool.length < room ? this.newPopupEntry()
			: pool.filter(e => !e.busy && !e.loading && !files.includes(e.file) && !stay.includes(e.file)).sort((a, b) => a.used - b.used)[0];
		if (!entry && pool.length < this.popupPoolSize()) entry = this.newPopupEntry();
		if (!entry) return;
		this.preloading = true;
		try {
			await this.loadInto(entry, next);
		} catch {
			// not important: it loads when tapped
		} finally {
			this.preloading = false;
		}
		entry.used = Date.now();
		this.preloadSoon(obsidian.Platform.isPhone ? 150 : 50);
	}

	async createBoard() {
		let path = "Keep board.base";
		for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = `Keep board ${i}.base`;
		const file = await this.app.vault.create(path, BOARD_BASE);
		await this.app.workspace.getLeaf(false).openFile(file);
	}
};

// The pop-up's editor keeps no back-and-forward list of its own: it shows note after note
// (the pop-up has its own way back, see NoteModal.close).
function forgetHistory(leaf) {
	const history = leaf?.history;
	if (Array.isArray(history?.backHistory)) history.backHistory.length = 0;
	if (Array.isArray(history?.forwardHistory)) history.forwardHistory.length = 0;
}

// A note in a pop-up over the board, like Keep's: a full editor. On a computer it covers
// only its board's tab, so other tabs stay usable and it waits there while another tab
// is in front; on a phone it takes the whole screen. A new note opens with its title
// selected; closed untouched, it is thrown away.
class NoteModal extends obsidian.Modal {
	constructor(plugin, file, { isNew = false, initial = "", boardLeaf = null } = {}) {
		super(plugin.app);
		this.plugin = plugin;
		this.file = file;
		this.isNew = isNew;
		this.initial = initial;
		this.createdName = file.basename;
		this.boardLeaf = boardLeaf;
		this.leaf = null;
	}

	// The note is loaded into the pop-up's editor first (out of sight), then the pop-up
	// appears with it - it never slides in empty.
	open() {
		void this.loadThenOpen();
	}

	async loadThenOpen() {
		try {
			this.leaf = await this.plugin.takePopupLeaf(this.file);
		} catch (err) {
			console.error("[Full Keep Mode] Couldn't open the note:", err);
		}
		super.open();
		this.measureNote();
		if (this.isNew) {
			// Ready to type, like Keep: the cursor in the note's text (or its first item) -
			// after the pop-up has finished opening (it focuses itself as it opens).
			window.setTimeout(() => {
				const cm = this.leaf?.view?.editor?.cm;
				if (!cm || !this.modalEl.isConnected) return;
				cm.focus();
				cm.dispatch({ selection: { anchor: cm.state.doc.length } });
			}, 0);
		}
	}

	// Shown now (its editor waited out of sight, where nothing is measured): measured for
	// what's drawn, at once and once the pop-up has come in (see hangMeasure) - unmeasured,
	// the wrapped lines of the first items went to the edge.
	measureNote(leaf = this.leaf) {
		const cm = leaf?.view?.editor?.cm;
		if (cm) for (const ms of [0, 350]) window.setTimeout(() => { if (cm.dom.isConnected) cm.dispatch({ effects: refreshEffect.of(null) }); }, ms);
	}

	async onOpen() {
		(this.plugin.openNotes ??= new Set()).add(this); // the open pop-ups (also for tests: which note is where)
		if (!this.isNew) this.plugin.countUse(this.file);
		this.history = []; // notes this pop-up went on from through links
		this.modalEl.addClass("fkm-note-modal");
		if (this.isNew) this.modalEl.addClass("fkm-new-note-modal");
		const content = this.contentEl;
		content.empty();
		if (obsidian.Platform.isPhone) {
			this.backArrow();
			this.swipeDownHidesKeyboard();
			this.cursorAboveKeyboard();
		} else if (this.boardLeaf) this.fitToBoard();
		if (this.leaf?.view?.file) {
			this.reveal(this.leaf);
			this.plugin.renderButtons(this.file); // title, colour, labels: right away
			this.renderBack();
			this.searchKeys();
			// The notes it links to are loaded once it's left alone (after a scroll: other links are on screen).
			this.plugin.preloadSoon();
			this.contentEl.addEventListener("scroll", () => this.plugin.preloadSoon(), { capture: true, passive: true });
			this.oneClickPerLink();
		} else {
			content.createEl("p", { text: "Couldn't open the editor." });
		}

	}

	// A link in the note: the linked note opens right here, in the pop-up (Obsidian would
	// open it in the tab behind the pop-up - the board's). Back returns to this note.
	async openNote(file) {
		if (this.isNew) await this.discardIfUntouched();
		const from = this.file;
		if (file !== from && !await this.turnTo(file, true)) return;
		this.history.push(from);
		this.arrived = Date.now(); // (see oneClickPerLink)
		this.showFile(this.leaf.view?.file);
		this.plugin.countUse(this.file);
	}

	async openLink(linktext, sourcePath, state) {
		if (this.isNew) await this.discardIfUntouched();
		const from = this.file;
		const target = this.app.metadataCache.getFirstLinkpathDest(obsidian.getLinkpath(linktext), sourcePath);
		const note = target instanceof obsidian.TFile && target.extension === "md" && target !== from;
		if (note && !await this.turnTo(target, true)) return;
		this.history.push(from);
		this.arrived = Date.now();
		if (note) this.showFile(target);
		// (To a heading or block; or in this same editor: a place in this note, a picture, a note that's
		// only made now.)
		const { leaf } = this;
		if (!note || obsidian.parseLinktext(linktext).subpath) await leaf.openLinkText(linktext, sourcePath, state);
		forgetHistory(leaf);
		if (this.leaf !== leaf) return; // (gone on, back or closed in the meantime)
		if (!note) this.showFile(leaf.view?.file);
		this.plugin.countUse(this.file);
	}

	// Another note's own editor takes this one's place: loaded and laid out beforehand (see
	// linkedNotes) it only has to be shown. This one waits as it was left, for the way back.
	// False: gone on elsewhere, or closed, while it was loading.
	async turnTo(file, fromStart = false) {
		const turn = (this.turn = (this.turn ?? 0) + 1);
		const { plugin } = this;
		this.goingOn = fromStart; // (loading: back stays on this note, see close)
		const leaf = await plugin.takePopupLeaf(file);
		if (turn === this.turn) this.goingOn = false;
		if (turn !== this.turn || !this.leaf) {
			plugin.returnPopupLeaf(leaf);
			return false;
		}
		const before = this.leaf;
		const typing = !!before.view?.editor?.cm?.hasFocus;
		const focused = before.containerEl.contains(document.activeElement);
		const waited = leaf.containerEl.parentElement === this.contentEl;
		const cm = leaf.view?.editor?.cm;
		this.leaf = leaf;
		this.reveal(leaf);
		// (From one to the other at once: a phone's keyboard stays.)
		if (typing) cm?.focus();
		else if (focused) {
			// (A button of the note's, as when a pop-up opens: the first one that can have it.)
			[...leaf.containerEl.querySelectorAll("button")].find(el => {
				el.focus({ preventScroll: true });
				return document.activeElement === el;
			});
		}
		plugin.returnPopupLeaf(before, this);
		if (cm && fromStart && plugin.popupPool.find(e => e.leaf === leaf)?.read) { // (read before, maybe further down)
			cm.dispatch({ selection: { anchor: bodyStart(cm.state.doc) } });
			cm.scrollDOM.scrollTop = 0;
		}
		if (!waited) this.measureNote();
		if (obsidian.Platform.isPhone) this.cursorAboveKeyboard();
		return true;
	}

	// The second click (or tap) of a double click on a link was meant for the link, not for
	// whatever the linked note has there: a box to tick, an item's x, another link.
	oneClickPerLink() {
		let late = 0;
		const swallow = event => {
			const now = Date.now();
			if (event.type === "pointerdown") late = now - (this.arrived ?? 0) < 400 ? now : 0;
			if (now - late > 1000 || !event.isTrusted) return;
			// (A finger that starts to scroll still scrolls.)
			if (event.cancelable && !["pointerdown", "touchstart"].includes(event.type)) event.preventDefault();
			event.stopPropagation();
		};
		for (const type of ["pointerdown", "touchstart", "touchend", "mousedown", "click", "dblclick"]) {
			this.contentEl.addEventListener(type, swallow, { capture: true, passive: type === "touchstart" });
		}
	}

	// A note behind the one that's shown: laid out like it, so that it can be there at once, but
	// not to be seen, tapped or typed in.
	keepBehind(leaf, measure = false) {
		const el = leaf.containerEl;
		el.addClass("fkm-waiting");
		el.inert = true;
		if (el.parentElement !== this.contentEl) this.contentEl.appendChild(el);
		if (measure) this.measureNote(leaf);
	}

	parkWaiting() {
		for (const { leaf } of this.plugin.popupPool ?? []) {
			if (leaf !== this.leaf && leaf.containerEl.parentElement === this.contentEl) this.plugin.parkPopupLeaf(leaf);
		}
	}

	reveal(leaf) {
		const el = leaf.containerEl;
		el.removeClass("fkm-waiting");
		el.inert = false;
		if (el.parentElement !== this.contentEl) this.contentEl.appendChild(el);
	}

	// The notes this one links to: the ones whose links are on screen, then the others.
	linkedNotes() {
		const { metadataCache } = this.app;
		const cache = metadataCache.getFileCache(this.file);
		if (!this.links || this.links.cache !== cache) {
			const to = (cache?.links ?? []).map(({ link, position }) => ({
				at: position.start.offset,
				file: metadataCache.getFirstLinkpathDest(obsidian.getLinkpath(link), this.file.path) ?? this.plugin.noteForLink(link, this.file.path),
			}));
			this.links = { cache, to: to.filter(({ file }) => file instanceof obsidian.TFile && file.extension === "md") };
		}
		const cm = this.leaf?.view?.editor?.cm;
		if (!cm || !this.links.to.length) return [];
		const { scrollTop, clientHeight } = cm.scrollDOM;
		const from = cm.lineBlockAtHeight(scrollTop).from;
		const to = cm.lineBlockAtHeight(scrollTop + clientHeight).to;
		const seen = ({ at }) => at >= from && at <= to;
		return [...new Set([...this.links.to.filter(seen), ...this.links.to].map(({ file }) => file))]
			.filter(file => file !== this.file && this.app.vault.getAbstractFileByPath(file.path) === file);
	}

	showFile(file) {
		if (!(file instanceof obsidian.TFile)) return;
		this.file = file;
		this.isNew = false;
		this.modalEl.removeClass("fkm-new-note-modal");
		this.plugin.renderButtons(file);
		this.renderBack();
		this.plugin.preloadSoon(); // (the notes it links to)
	}

	// Ctrl/Cmd+F (or whatever keys "Search current file" and "Search and replace in current
	// file" have): the search in this note. Obsidian's own command would look in the tab
	// behind the pop-up - the board's - and do nothing.
	searchKeys() {
		const hotkeys = this.app.hotkeyManager;
		const commands = [["editor:open-search", false, "F"], ["editor:open-search-replace", true, "H"]];
		for (const [id, replace, letter] of commands) {
			const keys = hotkeys?.getHotkeys?.(id) ?? hotkeys?.getDefaultHotkeys?.(id) ?? [{ modifiers: ["Mod"], key: letter }];
			for (const key of keys) {
				this.scope.register(key.modifiers, key.key, () => {
					this.searchInNote(replace);
					return false;
				});
			}
		}
	}

	searchInNote(replace) {
		const view = this.leaf?.view;
		if (!view) return;
		if (typeof view.showSearch === "function") {
			view.showSearch(replace);
			return;
		}
		this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
		this.app.commands.executeCommandById(replace ? "editor:open-search-replace" : "editor:open-search");
	}

	// Computers: after following a link, a back arrow to the note the link was in (phones
	// have Keep's back arrow already).
	renderBack() {
		const left = this.leaf?.view?.containerEl.querySelector(".view-header-left");
		if (!left || obsidian.Platform.isPhone) return;
		let back = left.querySelector(":scope > .fkm-popup-back");
		if (!back) {
			back = left.createDiv({ cls: "fkm-popup-back clickable-icon", attr: { "aria-label": "Back" } });
			left.prepend(back);
			obsidian.setIcon(back, "arrow-left");
			back.addEventListener("click", () => [...(this.plugin.openNotes ?? [])].find(m => m.leaf?.containerEl.contains(back))?.close());
		}
		back.toggleClass("is-shown", !!this.history?.length && this.modalEl.isConnected);
	}

	// Back from a linked note; with none to go back to, the pop-up closes.
	close() {
		this.followed = null; // (the same link can be followed again at once)
		if (this.goingOn && !this.closingForGood) { // (the linked note isn't there yet)
			this.goingOn = false;
			this.turn++;
			return;
		}
		if (this.history?.length && !this.closingForGood) {
			const previous = this.history.pop();
			if (previous instanceof obsidian.TFile && this.app.vault.getAbstractFileByPath(previous.path)) {
				if (previous === this.file) { // (a link to a place in the same note)
					this.showFile(previous);
					return;
				}
				void this.turnTo(previous).then(there => {
					if (there) this.showFile(previous);
				});
				return;
			}
		}
		super.close();
	}

	closeForGood() {
		this.closingForGood = true;
		super.close();
	}

	// Phones: Keep's back arrow (top left) instead of the close button.
	backArrow() {
		const close = this.modalEl.querySelector(":scope > .modal-close-button, :scope > .modal-header-button");
		if (close && !close.hasClass("fkm-back-button")) {
			close.addClass("fkm-back-button");
			close.empty();
			obsidian.setIcon(close, "arrow-left");
		}
	}

	// Phones: when the keyboard has come up, the note's text ends above it (styles.css); the
	// cursor, if it's now below, comes into sight.
	cursorAboveKeyboard() {
		const cm = this.leaf?.view?.editor?.cm;
		this.resizeObserver?.disconnect(); // (of the note before)
		if (!cm) return;
		let height = 0;
		this.resizeObserver = new ResizeObserver(() => {
			const now = cm.scrollDOM.clientHeight;
			if (now && now < height - 60 && cm.hasFocus) {
				cm.dispatch({ effects: EditorView.scrollIntoView(cm.state.selection.main.head, { y: "nearest", yMargin: 24 }) });
			}
			height = now;
		});
		this.resizeObserver.observe(cm.scrollDOM);
	}

	// Phones: swiping down over the note puts the keyboard away, like in Keep.
	// Not while selecting text: dragging a selection's handle down to the next lines is
	// a swipe down too, and putting the keyboard away ends the selection. Nor after a
	// long press (that's selecting, or moving the cursor with the magnifier).
	swipeDownHidesKeyboard() {
		let start = null;
		const selecting = () => !(window.getSelection()?.isCollapsed ?? true);
		this.modalEl.addEventListener("touchstart", event => {
			const t = event.touches[0];
			start = event.touches.length === 1 && !event.target.closest(".fkm-grip") && !selecting()
				? { x: t.clientX, y: t.clientY, time: Date.now(), moved: false } : null;
		}, { passive: true });
		this.modalEl.addEventListener("touchmove", event => {
			if (!start) return;
			const t = event.touches[0];
			const dy = t.clientY - start.y;
			if (!start.moved && Math.hypot(t.clientX - start.x, dy) > 10) {
				start.moved = true;
				if (Date.now() - start.time > 450) {
					start = null; // a long press first
					return;
				}
			}
			if (selecting()) {
				start = null;
				return;
			}
			if (dy < 40 || Math.abs(t.clientX - start.x) > dy) return;
			start = null;
			const focused = document.activeElement;
			if (focused instanceof HTMLElement && this.modalEl.contains(focused) && focused.isContentEditable) focused.blur();
		}, { passive: true });
		this.modalEl.addEventListener("touchend", () => { start = null; }, { passive: true });
	}

	// Computers: cover just the board's tab, and wait there while another tab is in front.
	fitToBoard() {
		const board = this.boardLeaf;
		const container = this.containerEl;
		container.addClass("fkm-note-container");
		const fit = () => {
			const r = board.containerEl.getBoundingClientRect();
			if (!r.width) return; // its tab is in the background
			// (The notes behind it don't follow each step of a resize; they're laid out again after it.)
			if (this.width && this.width !== r.width) {
				this.plugin.lastInput = Date.now();
				this.parkWaiting();
				this.plugin.preloadSoon();
			}
			this.width = r.width;
			Object.assign(container.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
		};
		fit();
		this.resizeObserver = new ResizeObserver(fit);
		this.resizeObserver.observe(board.containerEl);
		this.scopeActive = true;
		// Opened for a tab in the background (Ctrl+click): it waits there, hidden.
		if (this.app.workspace.getMostRecentLeaf() !== board && !board.containerEl.getBoundingClientRect().width) {
			container.addClass("fkm-hidden");
			this.app.keymap.popScope(this.scope);
			this.scopeActive = false;
		}
		this.leafRef = this.app.workspace.on("active-leaf-change", leaf => {
			if (!leaf || leaf === this.leaf) return;
			const show = leaf === board;
			container.toggleClass("fkm-hidden", !show);
			if (show) fit();
			// Escape and the pop-up's keys only while it's in front.
			if (show && !this.scopeActive) this.app.keymap.pushScope(this.scope);
			if (!show && this.scopeActive) this.app.keymap.popScope(this.scope);
			this.scopeActive = show;
		});
		// Its board's tab closed (or shows something else now): the pop-up goes with it.
		this.layoutRef = this.app.workspace.on("layout-change", () => {
			if (!board.containerEl.isConnected || !board.view?.containerEl?.querySelector(".fkm-board")) this.closeForGood();
		});
	}

	async onClose() {
		this.plugin.openNotes?.delete(this);
		this.resizeObserver?.disconnect();
		if (this.leafRef) this.app.workspace.offref(this.leafRef);
		if (this.layoutRef) this.app.workspace.offref(this.layoutRef);
		this.leaf?.view?.containerEl.querySelector(".fkm-popup-back")?.removeClass("is-shown");
		if (this.leaf) this.plugin.returnPopupLeaf(this.leaf);
		this.leaf = null;
		this.parkWaiting();
		this.contentEl.empty();
		if (this.isNew) await this.discardIfUntouched();
		this.plugin.boards.forEach(board => board.renderIfStale());
		this.plugin.preloadSoon();
	}

	// A new note closed (or left through a link) untouched is thrown away, like in Keep.
	async discardIfUntouched() {
		const file = this.app.vault.getAbstractFileByPath(this.file.path);
		if (file instanceof obsidian.TFile && file.basename === this.createdName) {
			const text = await this.app.vault.read(file);
			if (text.trim() === "" || text === this.initial) await this.app.fileManager.trashFile(file);
		}
	}
}

// What a card shows of a note: its first image, the text lines and unticked items
// (ticked ones are only counted, like on Keep's cards), with Markdown cleaned up. What
// counts as ticked is up to tickedLayout, as in the open note: everything in its "ticked
// items" section, so also an unticked item under a ticked one.
// `linkTitle`: what a link shows instead of the name in it (a note's title), or null.
function cardPreview(text, unit, settings, linkTitle = () => null) {
	const front = text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
	const lines = text.slice(front.length).split("\n");
	const image = /!\[\[([^\]|#]+)[^\]]*\]\]|!\[[^\]]*\]\(([^)\s]+)[^)]*\)/.exec(text.slice(front.length));
	const clean = md => md
		.replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
		.replace(/\[\[([^\]]*)\]\]/g, (m, name) => linkTitle(name) ?? name)
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/<\/?(?:b|i|u|s|strong|em|mark)>/g, "")
		.replace(/^#{1,6}\s+/, "")
		.replace(/^(\s*)[-*+] (?!\[)/, "$1• ")
		.replace(/(^|[^\\])(\*\*\*|\*\*|__|~~|==)/g, "$1")
		.replace(/(^|[^\\*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, "$1$2")
		.replace(/\\([!-/:-@[-`{-~])/g, "$1");
	// Checklist items with their own lines (Shift+Enter), as the note has them.
	const doc = { lines: lines.length, line: n => ({ text: lines[n - 1] }) };
	const itemAt = new Map(); // line index -> its item, and whether it counts as ticked
	const itemLines = new Set(); // line indexes of items' own further lines
	for (const block of findBlocks(doc, unit)) {
		const { hidden } = tickedLayout(block.items, settings);
		for (const [i, item] of block.items.entries()) {
			itemAt.set(item.line - 1, { item, ticked: item.checked || hidden.has(i) });
			for (let k = 1; k <= item.extra.length; k++) itemLines.add(item.line - 1 + k);
		}
	}
	const items = [];
	let ticked = 0;
	lines.forEach((line, index) => {
		if (itemLines.has(index)) return;
		const found = itemAt.get(index);
		if (found) {
			const { item } = found;
			if (found.ticked) ticked++;
			else {
				const text = [item.text, ...item.extra.map(l => l.trim())].map(clean).join("\n").trimEnd();
				items.push({ task: true, depth: item.depth, text, line: index });
			}
		} else if (line.trim()) {
			const textLine = clean(line).trim();
			if (textLine) items.push({ task: false, text: textLine });
		} else if (items.length && !items[items.length - 1].blank) {
			items.push({ blank: true });
		}
	});
	while (items.length && items[items.length - 1].blank) items.pop();
	return { image: image ? (image[1] ?? image[2]) : null, items: items.slice(0, 30), more: items.length > 30, ticked };
}

// The board: Keep's cards in columns (Pinned and Others), with the search bar and
// "Take a note…" on top. A view type of Obsidian's Bases.
//
// Every note has its card, at its place and with its height; but what a card shows is drawn
// only while it's near the screen, and for the notes used most. With hundreds of notes, all
// cards drawn took more memory than the rest of Obsidian: phones then end the app in the
// background, and it comes back stuck on Obsidian's logo.
const NEAR = 1200; // px above and below the screen: cards are drawn there (and emptied twice as far)
const MOST_USED_DRAWN = 20; // the cards of so many notes used most stay drawn
const CARD_IMAGE_MAX = 320; // = .fkm-card-image's max-height in styles.css
const imageShapes = new Map(); // a card's image -> its width / height, once loaded
// A card's height as it's laid out: in 64ths of a pixel (rounded otherwise, hundreds of empty
// cards add up to a visible shift), and without the zoom of an animation.
const exactHeight = card => Math.round(parseFloat(getComputedStyle(card).height) * 64) / 64;
class KeepBoardView extends (obsidian.BasesView ?? class {}) {
	constructor(controller, containerEl, plugin) {
		super(controller);
		this.type = BOARD_VIEW;
		this.plugin = plugin;
		this.boardController = controller;
		this.boardEl = containerEl;
		containerEl.addClass("fkm-board");
		containerEl.toggleClass("fkm-narrow", obsidian.Platform.isPhone);
		this.topEl = containerEl.createDiv({ cls: "fkm-board-top" });
		if (plugin.settings.searchBar) this.topEl.appendChild(plugin.searchBar());
		if (plugin.settings.takeANote) containerEl.appendChild(plugin.takeNoteBar());
		this.sectionsEl = containerEl.createDiv({ cls: "fkm-board-sections" });
		this.measureEl = containerEl.createDiv({ cls: "fkm-board-measure" });
		// A sample of a card's text: when it gets another size (a font has loaded, another font
		// size or theme), the cards' heights have to be measured again.
		const sample = containerEl.createDiv({ cls: "fkm-board-measure" });
		this.sampleEls = ["fkm-card-title", "fkm-card-body"].flatMap(cls => {
			const el = sample.createDiv({ cls });
			return [el, el.createSpan({ cls: "fkm-board-sample", text: "The quick brown fox jumps over 13 lazy dogs" })];
		});
		this.previews = new Map(); // path -> { made (from which version, with which settings), preview }
		this.heights = new WeakMap(); // preview -> { rest (what else is on the card), exact (its height), inner }
		this.columns = []; // the cards of each column, top to bottom
		this.drawn = new Set(); // the cards that are drawn
		this.renderToken = 0;
		this.width = 0;
		this.renderSoon = obsidian.debounce(() => void this.render(), 60, true);
		this.resizeObserver = new ResizeObserver(() => {
			const width = this.boardEl.clientWidth;
			if (width && Math.abs(width - this.width) > 2) this.layout();
			else if (width && this.look && this.look !== this.sampleLook()) this.measureAgain();
			else this.follow(); // (shown again, say)
			this.renderIfStale();
		});
		this.resizeObserver.observe(containerEl);
		for (const el of this.sampleEls) this.resizeObserver.observe(el);
		// What scrolls is the board, or the note it's embedded in.
		this.onScroll = event => {
			if (event.target.contains?.(this.boardEl)) this.follow();
		};
		plugin.boards.add(this);
		containerEl.addEventListener("scroll", () => plugin.preloadSoon(), { passive: true });

		// A click opens the note in the pop-up; the card's own buttons do their thing. With
		// Ctrl/Cmd (or the middle button), like in Keep's website: a new tab with the board
		// and the note open over it.
		const cardFile = event => {
			const card = event.target.closest?.(".fkm-card[data-path]");
			if (!card || event.target.closest(".fkm-card-actions, .fkm-card-pin, .fkm-card-check, a")) return null;
			const file = this.plugin.app.vault.getAbstractFileByPath(card.dataset.path);
			return file instanceof obsidian.TFile ? file : null;
		};
		containerEl.addEventListener("click", event => {
			const file = cardFile(event);
			if (!file) return;
			const where = obsidian.Platform.isMobile ? false : obsidian.Keymap.isModEvent(event);
			if (where) void plugin.openOnNewBoard(file, where, this.leafOf());
			else new NoteModal(plugin, file, { boardLeaf: this.leafOf() }).open();
		});
		containerEl.addEventListener("mousedown", event => {
			if (event.button === 1 && cardFile(event)) event.preventDefault(); // no autoscroll
		});
		containerEl.addEventListener("auxclick", event => {
			const file = event.button === 1 ? cardFile(event) : null;
			if (file) void plugin.openOnNewBoard(file, "tab", this.leafOf());
		});
		containerEl.addEventListener("contextmenu", event => {
			const card = event.target.closest?.(".fkm-card[data-path]");
			const file = card && this.plugin.app.vault.getAbstractFileByPath(card.dataset.path);
			if (!(file instanceof obsidian.TFile)) return;
			event.preventDefault();
			plugin.showCardMenu(file, event);
		});
		if (plugin.settings.dragCards) {
			if (obsidian.Platform.isMobile) plugin.wireTouchDrag(containerEl);
			else plugin.wireMouseDrag(containerEl);
		}
	}

	onDataUpdated() {
		// During an import the boards wait, and are drawn once at the end. Covered by a
		// note's pop-up (each save while typing changes the data) or in a hidden tab, the
		// board is drawn again once it's in sight.
		if (this.plugin.importing) this.plugin.boardsWaiting = true;
		else if (this.sections && this.outOfSight()) this.stale = true;
		else this.renderSoon();
	}

	outOfSight() {
		const leaf = this.leafOf();
		return !this.boardEl.clientWidth || [...(this.plugin.openNotes ?? [])].some(m => m.boardLeaf === leaf || !m.boardLeaf);
	}

	// In sight again (a pop-up closed, its tab shown): drawn if the data changed meanwhile.
	renderIfStale() {
		if (!this.stale || this.outOfSight()) return;
		this.stale = false;
		this.renderSoon();
	}

	onClose() {
		this.cleanup();
	}

	onunload() {
		this.cleanup();
	}

	cleanup() {
		this.leafContentEl?.removeClass("fkm-board-leaf", "fkm-has-board-bar");
		this.plugin.boards.delete(this);
		this.resizeObserver.disconnect();
		this.scrollDoc?.removeEventListener("scroll", this.onScroll, { capture: true });
	}

	isArchive() {
		return /archiv/i.test(this.boardController?.viewName ?? "");
	}

	// The tab this board is in.
	leafOf() {
		return this.plugin.app.workspace.getLeavesOfType("bases").find(leaf => leaf.view.containerEl.contains(this.boardEl)) ?? null;
	}

	async preview(file) {
		const { settings } = this.plugin;
		const made = `${file.stat.mtime} ${settings.sinkTicked} ${settings.ghostParents} ${this.plugin.titlesVersion}`;
		const known = this.previews.get(file.path);
		if (known && known.made === made) return known.preview;
		const preview = cardPreview(await this.plugin.app.vault.cachedRead(file), indentUnit(this.app), settings, name => this.plugin.linkTitle(name, file.path));
		this.previews.set(file.path, { made, preview });
		return preview;
	}

	async render() {
		const token = ++this.renderToken;
		// The tab shows a Keep board (styles.css: no Bases toolbar, Keep's greys).
		this.leafContentEl = this.boardEl.closest(".workspace-leaf-content") ?? this.leafContentEl;
		this.leafContentEl?.addClass("fkm-board-leaf");
		// Keep's top bar takes the place of Obsidian's title bar (styles.css).
		this.leafContentEl?.toggleClass("fkm-has-board-bar", !!this.topEl.childElementCount);
		this.plugin.app.nativeChrome?.requestPost?.();
		const plugin = this.plugin;
		const archive = this.isArchive();
		this.boardEl.toggleClass("fkm-archive", archive);
		const bar = this.topEl.querySelector(".fkm-board-bar");
		if (bar) plugin.renderSearchBar(bar);
		const files = (this.data?.data ?? []).map(entry => entry.file)
			.filter(file => file instanceof obsidian.TFile && file.extension === "md")
			.filter(file => archive || plugin.passes(file));
		// Searching, like Keep: the archived notes that match too, in a section at the end.
		const archived = archive ? [] : plugin.archivedMatches().filter(file => !files.includes(file) && plugin.passes(file));
		const all = [...files, ...archived];
		const previews = await Promise.all(all.map(file => this.preview(file)));
		if (token !== this.renderToken) return; // a newer render is on its way
		const cards = new Map(all.map((file, i) => [file, this.card(file, previews[i])]));
		const byOrder = (a, b) => plugin.boardOrder(b) - plugin.boardOrder(a);
		const byEdit = (a, b) => b.stat.mtime - a.stat.mtime;
		if (archive) {
			this.sections = [{ title: null, files: files.slice().sort(byEdit) }];
		} else {
			const pinned = files.filter(f => plugin.isPinned(f)).sort(byOrder);
			const others = files.filter(f => !plugin.isPinned(f)).sort(byOrder);
			const named = pinned.length || archived.length;
			this.sections = [
				{ title: pinned.length ? "Pinned" : null, files: pinned },
				{ title: named && others.length ? "Others" : null, files: others },
				{ title: "Archive", files: archived.sort(byEdit) },
			];
		}
		this.cards = cards;
		this.empty = !all.length;
		this.layout();
	}

	// Keep's masonry: fixed-width columns, each card going to the shortest one.
	layout() {
		const width = this.boardEl.clientWidth;
		this.width = width; // (0: hidden in the meantime; laid out when it's shown again)
		if (!width || !this.sections) return;
		const phone = obsidian.Platform.isPhone || width < 520;
		this.boardEl.toggleClass("fkm-narrow", phone);
		const gap = phone ? 8 : 16;
		// The board's side margins are set in styles.css (wider on phones with curved sides).
		const style = getComputedStyle(this.boardEl);
		const available = width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
		let columns;
		let cardWidth;
		if (phone) {
			columns = 2;
			cardWidth = Math.floor((available - gap) / 2);
		} else {
			cardWidth = 240;
			columns = Math.max(1, Math.floor((available + gap) / (cardWidth + gap)));
		}
		this.boardEl.style.setProperty("--fkm-card-width", `${cardWidth}px`);
		this.boardEl.style.setProperty("--fkm-card-gap", `${gap}px`);
		const were = this.cardPlaces();
		// Measure the cards, then place them.
		const all = this.sections.flatMap(section => section.files.map(file => this.cards.get(file)));
		this.measure(all);
		const sections = [];
		this.columns = [];
		for (const section of this.sections) {
			if (!section.files.length) continue;
			const sectionEl = createDiv({ cls: "fkm-board-section" });
			if (section.title) sectionEl.createDiv({ cls: "fkm-board-section-title", text: section.title });
			const row = sectionEl.createDiv({ cls: "fkm-board-columns" });
			const cols = Array.from({ length: columns }, () => ({ el: row.createDiv({ cls: "fkm-board-column" }), height: 0, cards: [] }));
			for (const file of section.files) {
				const card = this.cards.get(file);
				const col = cols.reduce((low, c) => (c.height < low.height ? c : low), cols[0]);
				col.el.appendChild(card);
				col.cards.push(card);
				col.height += Math.round(this.heightOf(card)) + gap;
			}
			this.columns.push(...cols.map(col => col.cards));
			sections.push(sectionEl);
		}
		if (this.empty) {
			const empty = createDiv({ cls: "fkm-board-empty" });
			const searching = this.plugin.boardFilter.text || this.plugin.boardFilter.tag || this.plugin.boardFilter.reminders;
			obsidian.setIcon(empty.createDiv({ cls: "fkm-board-empty-icon" }), this.isArchive() ? "archive" : searching ? "search" : "lightbulb");
			empty.createDiv({ text: this.isArchive() ? "Your archived notes appear here"
				: searching ? "No matching notes" : "Notes you add appear here" });
			sections.push(empty);
		}
		this.sectionsEl.replaceChildren(...sections);
		this.drawn = new Set(all.filter(card => card.fkmNote.drawn));
		this.favourites = null;
		this.follow();
		if (were) this.glideCards(were);
		this.plugin.preloadSoon();
	}

	// How high each card is with what it shows (without its image: see heightOf).
	// A few at a time, on copies: never all cards drawn at once. A card that shows the same as
	// before has the height it had.
	measure(cards) {
		const look = this.sampleLook();
		if (look !== this.look) this.heights = new WeakMap();
		this.look = look;
		const unknown = cards.filter(({ fkmNote: note }) => this.heights.get(note.preview)?.rest !== note.rest);
		for (let i = 0; i < unknown.length; i += 50) {
			const some = unknown.slice(i, i + 50);
			const copies = some.map(card => {
				const copy = card.cloneNode(false);
				copy.removeAttribute("style");
				this.fill(copy, card.fkmNote, false);
				return copy;
			});
			this.measureEl.replaceChildren(...copies);
			copies.forEach((copy, k) => this.heights.set(some[k].fkmNote.preview, {
				rest: some[k].fkmNote.rest,
				exact: exactHeight(copy),
				inner: copy.clientWidth,
			}));
		}
		this.measureEl.empty();
		for (const card of cards) if (!card.fkmNote.drawn) card.style.height = `${this.heightOf(card)}px`;
	}

	// The cards' text has another size now: the ones that aren't drawn get their new height
	// too (each stays in its column until the board is drawn again).
	measureAgain() {
		this.measure(this.columns.flat());
		this.follow();
	}

	sampleLook() {
		return this.sampleEls.map(el => {
			const style = getComputedStyle(el);
			return `${style.width} ${style.height}`;
		}).join(", ");
	}

	// (With its image, once that has been loaded.)
	heightOf(card) {
		const { preview, shows } = card.fkmNote;
		const { exact, inner } = this.heights.get(preview);
		const shape = shows.image ? imageShapes.get(shows.image) : 0;
		return exact + (shape ? Math.min(CARD_IMAGE_MAX, inner / shape) : 0);
	}

	// Draw the cards near the screen and those of the notes used most; empty the others.
	follow() {
		this.listen();
		if (!this.cards || !this.boardEl.clientWidth) return;
		const height = this.boardEl.ownerDocument.defaultView?.innerHeight ?? window.innerHeight;
		if (!this.favourites || this.favouritesFrom !== this.plugin.usesVersion) {
			this.favouritesFrom = this.plugin.usesVersion;
			this.favourites = new Set(this.plugin.mostUsed(MOST_USED_DRAWN, file => this.cards.has(file)).map(file => this.cards.get(file)));
		}
		const wanted = new Set(this.favourites);
		for (const cards of this.columns) {
			let from = 0;
			for (let to = cards.length; from < to;) { // the first card that reaches down to there
				const middle = (from + to) >> 1;
				if (cards[middle].getBoundingClientRect().bottom > -NEAR) to = middle;
				else from = middle + 1;
			}
			for (; from < cards.length && cards[from].getBoundingClientRect().top < height + NEAR; from++) wanted.add(cards[from]);
		}
		const far = [];
		for (const card of this.drawn) {
			if (wanted.has(card)) continue;
			const rect = card.getBoundingClientRect();
			if (rect.bottom > -2 * NEAR && rect.top < height + 2 * NEAR) continue;
			// (Never what's being dragged - a touch ends when what it began on goes - or has the focus.)
			if (card.hasClass("fkm-dragging") || card.contains(card.ownerDocument.activeElement)) continue;
			far.push([card, exactHeight(card)]);
		}
		for (const [card, was] of far) {
			card.style.height = `${was}px`;
			card.empty();
			card.fkmNote.drawn = false;
			this.drawn.delete(card);
		}
		for (const card of wanted) {
			if (card.fkmNote.drawn) continue;
			this.fill(card, card.fkmNote);
			card.style.height = "";
			card.fkmNote.drawn = true;
			this.drawn.add(card);
		}
	}

	// (A board can be moved to a window of its own.)
	listen() {
		const doc = this.boardEl.ownerDocument;
		if (doc === this.scrollDoc || !this.plugin.boards.has(this)) return; // (closed)
		this.scrollDoc?.removeEventListener("scroll", this.onScroll, { capture: true });
		this.scrollDoc = doc;
		doc.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
	}

	// Where the cards on screen are, if what's coming moves them (null: nothing glides).
	cardPlaces() {
		const { plugin } = this;
		const letGo = plugin.cardLetGo;
		if (Date.now() > (plugin.cardsMoveUntil ?? 0) || wantsCalm() || typeof this.boardEl.animate !== "function") return null;
		plugin.cardLetGo = null;
		const view = this.boardEl.getBoundingClientRect();
		const places = new Map();
		for (const card of this.sectionsEl.querySelectorAll(".fkm-card[data-path]")) {
			const rect = card.getBoundingClientRect();
			if (rect.bottom > view.top && rect.top < view.bottom) places.set(card.dataset.path, rect);
		}
		if (letGo && places.size && Date.now() - letGo.at < 1500) places.set(letGo.path, letGo.rect); // (just now)
		return places;
	}

	glideCards(places) {
		const view = this.boardEl.getBoundingClientRect();
		for (const card of this.sectionsEl.querySelectorAll(".fkm-card[data-path]")) {
			const rect = card.getBoundingClientRect();
			const was = places.get(card.dataset.path);
			if (was && rect.bottom > view.top && rect.top < view.bottom) glideFrom(card, was, rect);
		}
	}

	// The notes of the cards on screen (and a little below), top to bottom.
	visibleFiles() {
		const view = this.boardEl.getBoundingClientRect();
		if (!view.height) return [];
		const vault = this.plugin.app.vault;
		return [...this.sectionsEl.querySelectorAll(".fkm-card[data-path]")]
			.map(card => ({ card, r: card.getBoundingClientRect() }))
			.filter(({ r }) => r.height && r.bottom > view.top && r.top < view.bottom + view.height / 4)
			.sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left)
			.map(({ card }) => vault.getAbstractFileByPath(card.dataset.path))
			.filter(file => file instanceof obsidian.TFile);
	}

	// One note as a Keep card, still empty: what it shows is put in when it's drawn (fill).
	card(file, preview) {
		const plugin = this.plugin;
		const fm = plugin.frontmatterOf(file);
		const card = createDiv({ cls: "fkm-card", attr: { "data-path": file.path } });
		const color = plugin.settings.colorButton ? fm[COLOR_PROPERTY] : null;
		if (COLORS.some(c => c.id && c.id === color)) card.addClass("fkm-card-colored", `fkm-color-${color}`);
		const shows = this.shows(file, preview);
		const rest = JSON.stringify([shows.title, shows.reminder?.text, shows.labels, shows.buttons]); // (what its height depends on besides the preview)
		card.fkmNote = { file, preview, shows, rest, drawn: false };
		return card;
	}

	// All a card shows of its note, besides the preview of its text.
	shows(file, preview) {
		const plugin = this.plugin;
		const { settings } = plugin;
		const phone = obsidian.Platform.isPhone;
		let image = null;
		if (preview.image) {
			const target = /^https?:/.test(preview.image) ? null : plugin.app.metadataCache.getFirstLinkpathDest(decodeURI(preview.image), file.path);
			image = target ? plugin.app.vault.getResourcePath(target) : /^https?:/.test(preview.image) ? preview.image : null;
		}
		const reminder = settings.reminders ? plugin.reminderOf(file) : null;
		return {
			image,
			title: plugin.titleOf(file),
			pinned: settings.pinButton && !phone ? plugin.isPinned(file) : null,
			reminder: reminder ? { text: plugin.keepDate(reminder, true), past: reminder.isBefore(obsidian.moment()) } : null,
			labels: plugin.labelsOf(file).filter(l => l.toLowerCase() !== ARCHIVE_TAG),
			buttons: phone ? null : { reminders: settings.reminders, color: settings.colorButton, archived: plugin.isArchived(file) },
		};
	}

	// Draw what a card shows (`image`: false to measure it).
	fill(card, { file, preview, shows }, image = true) {
		const plugin = this.plugin;
		card.empty();
		if (shows.pinned !== null) {
			const { pinned } = shows;
			const pin = card.createDiv({ cls: "fkm-card-pin clickable-icon", attr: { "aria-label": pinned ? "Unpin note" : "Pin note" } });
			pin.toggleClass("is-pinned", pinned);
			obsidian.setIcon(pin, pinned ? PINNED_ICON : PIN_ICON);
			pin.addEventListener("click", () => void plugin.togglePin({ file }));
		}
		if (shows.image && image) {
			const img = card.createEl("img", { cls: "fkm-card-image", attr: { loading: "lazy", draggable: "false" } });
			// Once it has been loaded its place is known: drawn again, nothing below it moves.
			const shape = imageShapes.get(shows.image);
			if (shape) img.style.aspectRatio = String(shape);
			img.addEventListener("load", () => {
				if (img.naturalWidth && img.naturalHeight) imageShapes.set(shows.image, img.naturalWidth / img.naturalHeight);
			});
			img.addEventListener("error", () => {
				imageShapes.delete(shows.image);
				img.style.aspectRatio = "";
			});
			img.src = shows.image;
		}
		if (shows.title) card.createDiv({ cls: "fkm-card-title", text: shows.title });
		const body = card.createDiv({ cls: "fkm-card-body" });
		for (const item of preview.items) {
			if (item.blank) {
				body.createDiv({ cls: "fkm-card-blank" });
			} else if (item.task) {
				const row = body.createDiv({ cls: "fkm-card-item" });
				row.style.setProperty("--fkm-depth", String(Math.min(item.depth, 3)));
				const box = row.createEl("input", { cls: "fkm-card-check", type: "checkbox" });
				box.addEventListener("click", event => {
					event.preventDefault();
					event.stopPropagation();
					void plugin.tickInFile(file, item.line);
				});
				row.createSpan({ cls: "fkm-card-item-text", text: item.text });
			} else {
				body.createDiv({ cls: "fkm-card-text", text: item.text });
			}
		}
		if (preview.ticked) {
			body.createDiv({ cls: "fkm-card-ticked", text: `+ ${preview.ticked} ticked item${preview.ticked === 1 ? "" : "s"}` });
		}
		if (!shows.title && !preview.items.length && !preview.ticked && !preview.image) body.createDiv({ cls: "fkm-card-empty", text: "Empty note" });

		if (shows.reminder || shows.labels.length) {
			const chips = card.createDiv({ cls: "fkm-card-chips" });
			if (shows.reminder) {
				const chip = chips.createSpan({ cls: "fkm-card-chip fkm-card-reminder" });
				obsidian.setIcon(chip.createSpan({ cls: "fkm-card-chip-icon" }), "bell");
				chip.createSpan({ text: shows.reminder.text });
				if (shows.reminder.past) chip.addClass("is-past");
			}
			for (const label of shows.labels) chips.createSpan({ cls: "fkm-card-chip", text: label });
		}

		if (shows.buttons) {
			// Keep's buttons along the bottom of a card, shown on hover.
			const { reminders, color, archived } = shows.buttons;
			const actions = card.createDiv({ cls: "fkm-card-actions" });
			const action = (icon, label, run) => {
				const el = actions.createSpan({ cls: "clickable-icon", attr: { "aria-label": label } });
				obsidian.setIcon(el, icon);
				el.addEventListener("click", event => run(event));
			};
			if (reminders) action("bell", "Remind me", () => new ReminderModal(plugin, file).open());
			if (color) action("palette", "Colour", event => plugin.showColorMenu({ file }, event));
			action(archived ? "archive-restore" : "archive", archived ? "Unarchive" : "Archive", () => void plugin.toggleArchive({ file }));
			action("more-vertical", "More", event => plugin.showCardMenu(file, event));
		}
	}
}

// The bell's pop-up: quick picks like Keep's, a date and time field, and "Remove".
class ReminderModal extends obsidian.Modal {
	constructor(plugin, file) {
		super(plugin.app);
		this.plugin = plugin;
		this.file = file;
	}

	onOpen() {
		const { contentEl, plugin, file } = this;
		this.modalEl.addClass("fkm-reminder-modal");
		this.titleEl.setText("Remind me");
		const current = plugin.reminderOf(file);
		const now = obsidian.moment();
		const set = async time => {
			await plugin.setReminder(file, time);
			this.close();
			new obsidian.Notice(time ? `Reminder set: ${time.format("ddd D MMM, HH:mm")}` : "Reminder removed");
		};

		const later = now.clone().hour(20).minute(0).second(0); // Keep: 8 PM
		const picks = [
			now.hour() < 19 ? ["Later today", later] : null,
			["Tomorrow", now.clone().add(1, "day").hour(8).minute(0).second(0)],
			["Next week", now.clone().add(1, "week").startOf("isoWeek").hour(8).minute(0).second(0)],
		].filter(Boolean);
		const list = contentEl.createDiv({ cls: "fkm-reminder-picks" });
		for (const [label, time] of picks) {
			const row = list.createEl("button", { cls: "fkm-reminder-pick" });
			row.createSpan({ text: label });
			row.createSpan({ cls: "fkm-reminder-pick-time", text: time.format("ddd HH:mm") });
			row.addEventListener("click", () => void set(time));
		}

		const custom = contentEl.createDiv({ cls: "fkm-reminder-custom" });
		const input = custom.createEl("input", { type: "datetime-local" });
		input.value = (current ?? now.clone().add(1, "hour").startOf("hour")).format("YYYY-MM-DDTHH:mm");
		const save = custom.createEl("button", { cls: "mod-cta", text: "Save" });
		save.addEventListener("click", () => {
			const time = obsidian.moment(input.value, "YYYY-MM-DDTHH:mm", true);
			if (time.isValid()) void set(time);
		});

		if (current) {
			const remove = contentEl.createEl("button", { cls: "fkm-reminder-remove mod-warning", text: "Remove reminder" });
			remove.addEventListener("click", () => void set(null));
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

// Keep's side menu: Notes, Reminders, the labels and Archive. A click shows them on the board.
class LabelsView extends obsidian.ItemView {
	constructor(leaf, plugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return LABELS_VIEW;
	}

	getDisplayText() {
		return "Labels";
	}

	getIcon() {
		return "tags";
	}

	async onOpen() {
		this.render();
		// One side menu: a copy Obsidian brought back after the plugin was reloaded goes.
		window.setTimeout(() => this.plugin.labelsView(), 0);
	}

	render() {
		const el = this.contentEl;
		el.empty();
		el.addClass("fkm-labels-view");
		const active = this.plugin.activeLabel ?? "notes";
		const item = (what, icon, text) => {
			const row = el.createDiv({ cls: "fkm-labels-item tappable" });
			row.toggleClass("is-active", what === active);
			obsidian.setIcon(row.createSpan({ cls: "fkm-labels-icon" }), icon);
			row.createSpan({ cls: "fkm-labels-text", text });
			row.addEventListener("click", () => void this.plugin.showOnBoard(what));
		};
		item("notes", "lightbulb", "Notes");
		if (this.plugin.settings.reminders) item("reminders", "bell", "Reminders");
		const labels = this.plugin.allLabels();
		if (labels.length) el.createDiv({ cls: "fkm-labels-heading", text: "Labels" });
		for (const label of labels) item(`label:${label}`, "tag", label);
		if (labels.length) {
			const edit = el.createDiv({ cls: "fkm-labels-item fkm-labels-edit tappable" });
			obsidian.setIcon(edit.createSpan({ cls: "fkm-labels-icon" }), "pencil");
			edit.createSpan({ cls: "fkm-labels-text", text: "Edit labels" });
			edit.addEventListener("click", () => new EditLabelsModal(this.plugin).open());
		}
		el.createDiv({ cls: "fkm-labels-separator" });
		item("archive", "archive", "Archive");
	}
}

// Keep's "Label note": tick the note's labels, or type a new one.
class LabelModal extends obsidian.Modal {
	constructor(plugin, file) {
		super(plugin.app);
		this.plugin = plugin;
		this.file = file;
	}

	onOpen() {
		this.modalEl.addClass("fkm-label-modal");
		this.titleEl.setText("Label note");
		this.checked = new Set(this.plugin.labelsOf(this.file).map(l => l.toLowerCase()));
		this.known = this.plugin.allLabels();
		this.input = this.contentEl.createEl("input", { type: "text", placeholder: "Enter label name", cls: "fkm-label-input" });
		this.list = this.contentEl.createDiv({ cls: "fkm-label-list" });
		this.input.addEventListener("input", () => this.renderList());
		this.input.addEventListener("keydown", event => {
			if (event.key === "Enter") {
				event.preventDefault();
				const name = this.cleanName(this.input.value);
				if (name) void this.toggle(this.known.find(l => l.toLowerCase() === name.toLowerCase()) ?? name, true);
			}
		});
		this.renderList();
		if (!obsidian.Platform.isMobile) this.input.focus();
	}

	// Obsidian tags have no spaces and only letters, digits, "_", "-" and "/".
	cleanName(text) {
		return LabelModal.cleanName(text);
	}

	static cleanName(text) {
		const name = text.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_\-/]/gu, "");
		return /^\d+$/.test(name) ? `${name}-` : name;
	}

	async toggle(label, on) {
		await this.plugin.setLabel(this.file, label, on);
		if (on) this.checked.add(label.toLowerCase());
		else this.checked.delete(label.toLowerCase());
		if (!this.known.some(l => l.toLowerCase() === label.toLowerCase())) this.known = [...this.known, label].sort((a, b) => a.localeCompare(b));
		this.input.value = "";
		this.renderList();
	}

	renderList() {
		const list = this.list;
		list.empty();
		const query = this.input.value.trim().toLowerCase();
		const shown = this.known.filter(l => l.toLowerCase().includes(query.replace(/\s+/g, "-")));
		for (const label of shown) {
			const row = list.createEl("label", { cls: "fkm-label-row" });
			const box = row.createEl("input", { type: "checkbox" });
			box.checked = this.checked.has(label.toLowerCase());
			box.addEventListener("change", () => void this.toggle(label, box.checked));
			row.createSpan({ text: label });
		}
		const name = this.cleanName(this.input.value);
		if (name && !this.known.some(l => l.toLowerCase() === name.toLowerCase())) {
			const create = list.createDiv({ cls: "fkm-label-create tappable" });
			obsidian.setIcon(create.createSpan(), "plus");
			create.createSpan({ text: `Create "${name}"` });
			create.addEventListener("click", () => void this.toggle(name, true));
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

// Keep's "Edit labels": every label with a bin (delete) and a pencil (rename); a new
// name is saved with Enter, the tick, or when you click elsewhere.
class EditLabelsModal extends obsidian.Modal {
	constructor(plugin) {
		super(plugin.app);
		this.plugin = plugin;
	}

	onOpen() {
		this.modalEl.addClass("fkm-edit-labels-modal");
		this.titleEl.setText("Edit labels");
		this.labels = this.plugin.allLabels();
		this.list = this.contentEl.createDiv({ cls: "fkm-edit-labels-list" });
		const footer = this.contentEl.createDiv({ cls: "fkm-edit-labels-footer" });
		footer.createEl("button", { text: "Done" }).addEventListener("click", () => this.close());
		this.renderList();
	}

	renderList() {
		this.list.empty();
		this.rows = [];
		if (!this.labels.length) this.list.createDiv({ cls: "fkm-edit-labels-empty", text: "No labels" });
		for (const label of this.labels) {
			const row = this.list.createDiv({ cls: "fkm-edit-labels-row", attr: { "data-label": label } });
			const remove = row.createSpan({ cls: "fkm-edit-labels-delete clickable-icon", attr: { "aria-label": "Delete label" } });
			obsidian.setIcon(remove, "trash-2");
			const input = row.createEl("input", { type: "text", value: label, attr: { "aria-label": "Label name" } });
			const save = row.createSpan({ cls: "fkm-edit-labels-save clickable-icon", attr: { "aria-label": "Rename label" } });
			obsidian.setIcon(save, "pencil");
			const error = this.list.createDiv({ cls: "fkm-edit-labels-error" });
			const entry = { label, input, error, busy: false };
			this.rows.push(entry);
			input.addEventListener("focus", () => obsidian.setIcon(save, "check"));
			input.addEventListener("blur", () => obsidian.setIcon(save, "pencil"));
			input.addEventListener("keydown", event => {
				if (event.key === "Enter") {
					event.preventDefault();
					void this.rename(entry);
				}
			});
			input.addEventListener("change", () => void this.rename(entry));
			save.addEventListener("mousedown", event => event.preventDefault()); // keep the focus in the name
			save.addEventListener("click", () => {
				if (document.activeElement === input) void this.rename(entry);
				else input.focus();
			});
			remove.addEventListener("click", () => this.confirmDelete(label));
		}
	}

	async rename(entry) {
		if (entry.busy) return;
		const { label, input, error } = entry;
		const name = LabelModal.cleanName(input.value);
		error.setText("");
		if (!name) {
			input.value = label;
			return;
		}
		if (name === label) {
			input.value = label;
			return;
		}
		if (name.toLowerCase() !== label.toLowerCase() && this.labels.some(l => l.toLowerCase() === name.toLowerCase())) {
			error.setText("Label already exists");
			return;
		}
		entry.busy = true;
		input.disabled = true;
		await this.plugin.editLabel(label, name);
		this.labels = this.labels.map(l => (l === label ? name : l)).sort((a, b) => a.localeCompare(b));
		this.renderList();
	}

	confirmDelete(label) {
		const count = this.plugin.notesWithLabel(label).length;
		const confirm = new obsidian.Modal(this.app);
		confirm.modalEl.addClass("fkm-confirm-modal");
		confirm.titleEl.setText("Delete label");
		confirm.contentEl.createEl("p", { text: `"${label}" is removed from ${count === 1 ? "its note" : `its ${count} notes`}. The notes won't be deleted.` });
		const buttons = confirm.contentEl.createDiv({ cls: "modal-button-container" });
		buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => confirm.close());
		buttons.createEl("button", { text: "Delete", cls: "mod-warning" }).addEventListener("click", async () => {
			confirm.close();
			await this.plugin.editLabel(label, null);
			this.labels = this.labels.filter(l => l !== label);
			this.renderList();
		});
		confirm.open();
	}

	onClose() {
		// A new name typed but not yet saved is saved too, like Keep's "Done".
		for (const entry of this.rows ?? []) {
			if (!entry.busy && entry.input.value !== entry.label) void this.rename(entry);
		}
		this.contentEl.empty();
	}
}

// "Import from Google Keep": choose the export folder (or a Takeout folder), and
// the notes come in as Full Keep Mode notes.
class ImportModal extends obsidian.Modal {
	constructor(plugin) {
		super(plugin.app);
		this.plugin = plugin;
	}

	onOpen() {
		const { contentEl } = this;
		this.modalEl.addClass("fkm-import-modal");
		this.titleEl.setText("Import from Google Keep");
		if (!obsidian.Platform.isDesktopApp) {
			contentEl.createEl("p", { text: "Import on a computer; the notes then sync to your phone like any other notes." });
			return;
		}
		const intro = contentEl.createDiv({ cls: "fkm-import-intro" });
		intro.createEl("p", { text: "Everything, including the order of your notes on the board and checklist sub-items: export your Keep with the script keep_export.py (see the plugin's README), then choose its folder here." });
		intro.createEl("p", { text: "Or a Google Takeout of Keep (takeout.google.com): it has your notes, colours, labels, pins and images, but not the order of your notes or checklist sub-items." });
		let folder = "Keep";
		new obsidian.Setting(contentEl)
			.setName("Put the notes in")
			.setDesc("A folder in your vault.")
			.addText(t => t.setValue(folder).onChange(value => { folder = value.trim() || "Keep"; }));
		const input = contentEl.createEl("input", { type: "file", attr: { webkitdirectory: "", multiple: "" } });
		input.style.display = "none";
		const status = contentEl.createDiv({ cls: "fkm-import-status" });
		new obsidian.Setting(contentEl)
			.setName("Your Keep export")
			.setDesc("The keep-export folder, or the Keep folder of an unzipped Takeout.")
			.addButton(b => b.setCta().setButtonText("Choose folder and import…").onClick(() => input.click()));
		input.addEventListener("change", async () => {
			const files = [...(input.files ?? [])].map(f => ({
				path: f.webkitRelativePath || f.name,
				name: f.name,
				text: () => f.text(),
				bytes: () => f.arrayBuffer(),
			}));
			if (!files.length) return;
			status.setText("Importing…");
			try {
				const r = await this.plugin.importKeep({ files }, folder, text => status.setText(text));
				const lines = [`${r.imported} notes imported into "${folder}"`];
				if (r.files) lines.push(`${r.files} images and files`);
				if (r.subItems) lines.push(`${r.subItems} sub-items`);
				if (r.skipped) lines.push(`${r.skipped} notes from Keep's trash left out`);
				if (r.missingFiles) lines.push(`${r.missingFiles} files not found in the folder`);
				status.setText(lines.join(" · ") + ".");
				if (r.kind === "takeout") {
					status.createEl("p", { text: "From Takeout: the board shows the newest notes first, and checklist sub-items came in flat." });
				}
				const hasBoard = this.app.vault.getFiles().some(f => f.extension === "base");
				if (!hasBoard) await this.plugin.createBoard();
			} catch (error) {
				console.error("[Full Keep Mode] Import failed:", error);
				status.setText(`Couldn't import: ${error.message}`);
			}
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}
