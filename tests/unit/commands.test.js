"use strict";
// tests/unit/commands.test.js
//
// Command loader: every command file in scripts/cmds/ loads under the
// module stubs (no npm install), every module has config.name +
// config.category + onStart, names/aliases never collide across files,
// deleted commands stay deleted, and event files load too.
//
// Counts are read from the tree at run time, not hardcoded: parallel
// agents deleted 14 more command files mid-task (the brief's "120" is
// stale — see the final report), so this file asserts what the tree
// actually contains.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: false });

const CMDS_DIR = path.join(ROOT, "scripts", "cmds");
const EVENTS_DIR = path.join(ROOT, "scripts", "events");

function commandFiles() {
	return fs.readdirSync(CMDS_DIR)
		.filter((f) => f.endsWith(".js") && !f.endsWith(".eg.js"))
		.sort();
}

function loadAll(files, dir) {
	const loaded = [];
	const failures = [];
	for (const file of files) {
		try {
			const mod = withUnrefedTimers(() => require(path.join(dir, file)));
			loaded.push({ file, mod });
		} catch (err) {
			failures.push({ file, error: err && err.message });
		}
	}
	return { loaded, failures };
}

test("every command file loads without throwing", () => {
	const files = commandFiles();
	assert.ok(files.length >= 100, `expected >=100 command files, found ${files.length}`);
	const { loaded, failures } = loadAll(files, CMDS_DIR);
	assert.deepStrictEqual(failures, [], `these command files failed to load: ${JSON.stringify(failures, null, 2)}`);
	assert.strictEqual(loaded.length, files.length);
});

test("every command has config.name + config.category + onStart", () => {
	const { loaded, failures } = loadAll(commandFiles(), CMDS_DIR);
	assert.deepStrictEqual(failures, []);
	const problems = [];
	for (const { file, mod } of loaded) {
		if (!mod.config) { problems.push(`${file}: no config`); continue; }
		if (typeof mod.config.name !== "string" || !mod.config.name)
			problems.push(`${file}: config.name missing/empty`);
		if (typeof mod.config.category !== "string" || !mod.config.category)
			problems.push(`${file}: config.category missing/empty`);
		if (typeof mod.onStart !== "function")
			problems.push(`${file}: onStart is not a function`);
		const role = mod.config.role;
		if (role !== undefined) {
			const roles = typeof role === "object" ? Object.values(role) : [role];
			for (const r of roles)
				if (!Number.isInteger(r) || r < 0 || r > 5)
					problems.push(`${file}: role ${JSON.stringify(r)} out of range 0-5`);
		}
		for (const key of ["countDown", "cooldowns"]) {
			const v = mod.config[key];
			if (v !== undefined && (typeof v !== "number" || Number.isNaN(v) || v < 0))
				problems.push(`${file}: ${key} must be a non-negative number, got ${v}`);
		}
	}
	assert.deepStrictEqual(problems, []);
});

test("no command name / alias collisions across files", () => {
	const { loaded, failures } = loadAll(commandFiles(), CMDS_DIR);
	assert.deepStrictEqual(failures, []);
	const owners = new Map(); // lowercased name-or-alias -> file
	const collisions = [];
	function claim(key, file, kind) {
		const lower = String(key).toLowerCase();
		if (owners.has(lower) && owners.get(lower) !== file)
			collisions.push(`${kind} "${key}" claimed by both ${owners.get(lower)} and ${file}`);
		else if (!owners.has(lower))
			owners.set(lower, file);
	}
	for (const { file, mod } of loaded) {
		claim(mod.config.name, file, "name");
		for (const alias of mod.config.aliases || [])
			claim(alias, file, "alias");
	}
	assert.deepStrictEqual(collisions, []);
});

test("deleted commands stay deleted; ported commands exist", () => {
	const files = new Set(fs.readdirSync(CMDS_DIR).map((f) => f.toLowerCase()));
	// Security-held deletions only: getfbstate leaks the session, update
	// executes remote code. Policy reversed 2026-11-21 by the user — eval,
	// shell, sing, song and the other old commands are restored on purpose.
	for (const gone of ["update.js", "getfbstate.js"])
		assert.ok(!files.has(gone), `${gone} must stay deleted`);
	// Restored from the old IMuy-Goat repo (user's word, 2026-11-21).
	for (const back of ["eval.js", "shell.js", "sing.js", "song.js"])
		assert.ok(files.has(back), `${back} must exist (restored)`);
	// Ported from the IG bot (PORT_NOTES.md).
	assert.ok(files.has("mj.js"), "mj.js must exist");
	assert.ok(files.has("pinterest.js"), "pinterest.js must exist");
	const mj = withUnrefedTimers(() => require(path.join(CMDS_DIR, "mj.js")));
	const pin = withUnrefedTimers(() => require(path.join(CMDS_DIR, "pinterest.js")));
	assert.strictEqual(mj.config.name, "mj");
	assert.strictEqual(pin.config.name, "pinterest");
	assert.ok((pin.config.aliases || []).includes("pin"), "pinterest keeps the `pin` alias");
});

test("every event file loads and has config.name + onStart", () => {
	const files = fs.readdirSync(EVENTS_DIR)
		.filter((f) => f.endsWith(".js") && !f.endsWith(".eg.js"))
		.sort();
	assert.ok(files.length >= 5, `expected >=5 event files, found ${files.length}`);
	const { loaded, failures } = loadAll(files, EVENTS_DIR);
	assert.deepStrictEqual(failures, []);
	const problems = [];
	for (const { file, mod } of loaded) {
		if (!mod.config || typeof mod.config.name !== "string" || !mod.config.name)
			problems.push(`${file}: config.name missing/empty`);
		if (typeof mod.onStart !== "function")
			problems.push(`${file}: onStart is not a function`);
	}
	assert.deepStrictEqual(problems, []);
});
