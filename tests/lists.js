// Checks of how main.js reads checklists, without Obsidian: what must hold for every note,
// on tricky notes and on thousands of random ones. Runs before each release:
//     node tests/lists.js                       (the release workflow does)
//     python tests/release_check.py <vault>     (also on a vault's real notes)
"use strict";

// The plain functions of a build of main.js.
function loadBuild(source) {
	const anything = () => new Proxy(function () {}, {
		get: (target, key) => (key === "prototype" ? target.prototype : key === Symbol.toPrimitive ? () => "" : anything()),
		apply: () => anything(),
		construct: () => ({}),
	});
	const stub = () => new Proxy({}, { get: (_, key) => (key === "BasesView" ? class {} : anything()) });
	const module = { exports: {} };
	return new Function("module", "exports", "require", `${source}\nreturn { findBlocks, tickedLayout, cardPreview, renderItem };`)(module, module.exports, stub);
}

const UNIT = { useTab: true, tabSize: 4, text: "\t" };
const DEFAULTS = { sinkTicked: true, ghostParents: true };

// What a note shows: its list when open, and its card on the board (lines: in the text
// below the properties; the card has room for the first ones only).
function shows(build, text, settings = DEFAULTS) {
	const body = text.slice((text.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "").length);
	const skip = text.split("\n").length - body.split("\n").length;
	const lines = text.split("\n");
	const doc = { lines: lines.length, line: n => ({ text: lines[n - 1] }) };
	const blocks = build.findBlocks(doc, UNIT);
	const list = [];
	let inSection = 0;
	for (const block of blocks) {
		const { hidden } = build.tickedLayout(block.items, settings);
		block.items.forEach((item, i) => {
			// Ticked items left in the list (a setting) are only counted on the card.
			if (hidden.has(i) || item.checked) inSection++;
			else list.push({ line: item.line - 1 - skip, depth: item.depth, text: [item.text, ...item.extra.map(l => l.trim())].join("\n").trimEnd() });
		});
	}
	const preview = build.cardPreview(text, UNIT, settings);
	const card = preview.items.filter(item => item.task);
	return { lines, blocks, list, inSection, card, more: preview.more, cardTicked: preview.ticked };
}

// What's wrong with how a build reads a note (nothing, or the first thing found).
function problem(build, text, settings = DEFAULTS) {
	const { lines, blocks, list, inSection, card, more, cardTicked } = shows(build, text, settings);
	const at = items => items.map(item => item.line).join(",");
	if (at(card) !== at(list.slice(0, card.length)) || (!more && card.length !== list.length)) {
		return `the card and the open note list different items (lines ${at(card.slice(0, 5))} / ${at(list.slice(0, 5))})`;
	}
	if (cardTicked !== inSection) return `the card counts ${cardTicked} ticked items, the open note ${inSection}`;
	for (const block of blocks) {
		let next = block.fromLine;
		for (const item of block.items) {
			if (item.line !== next) return `line ${next} of the list belongs to no item, or to two`;
			next += 1 + item.extra.length;
		}
		if (next !== block.toLine + 1) return `the end of the list (line ${next}) belongs to no item`;
		// Moving or ticking an item writes its whole list anew: nothing may get lost.
		const same = line => line.replace(/^([ \t]*[-*+] \[.\])(?:\s|$)/, "$1 ");
		const before = lines.slice(block.fromLine - 1, block.toLine).map(same).join("\n");
		const after = block.items.map(item => build.renderItem({ ...item, origDepth: item.depth }, UNIT)).join("\n").split("\n").map(same).join("\n");
		if (before !== after) return `writing the list at line ${block.fromLine} anew changes it`;
	}
	return null;
}

// Notes that went wrong before, or could.
const TRICKY = [
	"- [ ] A\n- [x] B\n- [ ] C\n",
	"- [x] Done\n\t- [ ] open under done\n- [ ] Open\n", // an unticked item under a ticked one
	"- [x] Done\n\t- [x] too\n\t- [ ] no-break space\n- [ ] Open\n", // 2.5.32's card showed it, the note didn't
	"- [ ] Open\n\t- [ ] Sub\nline without indentation\n\t- [ ] Next\n",
	"- [ ] Open\n\t- [x] Sub\n\t\tits own line\n\n\t\tand one more\n- [x] Last\n\nText\n\n- [ ] Second list\n",
	"---\nkeep_title: T\ntags:\n  - ToDo\n---\n- [x] A\n\t- [ ] B\n- [ ] C\n",
	"- [ ]\n- [ ] \n- [x]\n\t- [ ]\n",
	"* [ ] star\n+ [X] plus\n- [-] dropped\n\t\t- [ ] deep\n",
	"Just text\n\n# Heading\n- plain\n1. one\n",
	"",
];

// Repeatable random notes.
function randomNotes(count, seed = 20261211) {
	const random = () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const pick = list => list[Math.floor(random() * list.length)];
	const notes = [];
	for (let k = 0; k < count; k++) {
		const lines = [];
		if (random() < 0.3) lines.push("---", "keep_title: T", ...(random() < 0.5 ? ["tags:", "  - ToDo"] : []), "---");
		for (let n = 1 + Math.floor(random() * 14); n > 0; n--) {
			const indent = pick(["", "", "\t", "\t", "\t\t", "    ", "  "]);
			const r = random();
			if (r < 0.7) lines.push(`${indent}${pick(["-", "-", "-", "*", "+"])} [${pick([" ", " ", "x", "x", "X"])}]${pick([" ", " ", " ", " ", "\t", ""])}${pick(["milk", "**bread**", "[[A note]]", "", "1. numbered", "# hash"])}`);
			else if (r < 0.8) lines.push(`${indent}${pick(["own line", "-dash", "1\\. one"])}`);
			else if (r < 0.9) lines.push(pick(["", "", "\t", "\t\t"]));
			else lines.push(pick(["plain text", "# Heading", "- bullet", "1. one", "> quote", "---", "```"]));
		}
		if (lines[0] === "---" && lines[1] !== "keep_title: T") lines[0] = "text"; // else properties to Obsidian, not a list
		notes.push(lines.join("\n") + (random() < 0.8 ? "\n" : ""));
	}
	return notes;
}

// All problems on the tricky and random notes, with every setting that matters.
function selfCheck(build) {
	const found = [];
	for (const text of [...TRICKY, ...randomNotes(5000)]) {
		for (const sinkTicked of [true, false]) {
			for (const ghostParents of [true, false]) {
				const what = problem(build, text, { sinkTicked, ghostParents });
				if (what) found.push(`${what} - ${JSON.stringify(text)} (${JSON.stringify({ sinkTicked, ghostParents })})`);
			}
		}
	}
	return found;
}

// (Not inside Obsidian, where monkey.py loads this: its windows have Node's functions, too.)
if (typeof window === "undefined" && typeof require === "function") {
	const source = require("fs").readFileSync(require("path").join(__dirname, "..", "main.js"), "utf8");
	const found = selfCheck(loadBuild(source));
	found.slice(0, 5).forEach(line => console.log(`FAIL  ${line}`));
	console.log(found.length ? `${found.length} problems` : "PASS  every note reads the same on its card and when open");
	process.exit(found.length ? 1 : 0);
}
