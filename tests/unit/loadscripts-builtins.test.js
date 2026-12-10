"use strict";
// tests/unit/loadscripts-builtins.test.js
//
// Regression test for the VPS boot failure (2026-11-21): the command loader
// (bot/login/loadScripts.js) scans each command file for require() calls and
// throws when a required package is missing from node_modules. Node builtins
// (fs, crypto, os, stream, ...) never live in node_modules, so without a
// builtin skip every command that requires one fails to load — including
// help.js. The old package.json masked this with bogus builtin pseudo-deps
// (since removed); the loader must skip builtins explicitly.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { installStubs } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: false });

const loadScripts = require(path.join(ROOT, "bot/login/loadScripts.js"));
const { isBuiltinPackage } = loadScripts;

test("isBuiltinPackage recognizes Node builtins (both bare and node: forms)", () => {
	for (const name of ["fs", "path", "crypto", "os", "stream", "process", "util", "https", "child_process", "events", "http"])
		assert.strictEqual(isBuiltinPackage(name), true, `${name} is a builtin`);
	assert.strictEqual(isBuiltinPackage("node:fs"), true, "node:fs is a builtin");
	assert.strictEqual(isBuiltinPackage("node:stream"), true, "node:stream is a builtin");
});

test("isBuiltinPackage rejects real npm packages", () => {
	for (const name of ["axios", "canvas", "fs-extra", "moment-timezone", "sqlite3", "cheerio", "jimp", "sequelize"])
		assert.strictEqual(isBuiltinPackage(name), false, `${name} is an npm package, not a builtin`);
});

test("every builtin required by any command/event file is covered by the skip", () => {
	const re = /require(\s+|)\((\s+|)[`'"]([^`'"]+)[`'"](\s+|)\)/g;
	const { builtinModules } = require("module");
	let builtinCount = 0;
	for (const folder of ["cmds", "events"]) {
		const dir = path.join(ROOT, "scripts", folder);
		for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".js"))) {
			const content = fs.readFileSync(path.join(dir, file), "utf8");
			let m;
			while ((m = re.exec(content))) {
				let p = m[3];
				if (p.startsWith("/") || p.startsWith("./") || p.startsWith("../"))
					continue;
				p = p.startsWith("@") ? p.split("/").slice(0, 2).join("/") : p.split("/")[0];
				if (builtinModules.includes(p)) {
					builtinCount++;
					assert.strictEqual(isBuiltinPackage(p), true, `${file} requires builtin ${p} — the loader must skip it`);
				}
			}
		}
	}
	assert.ok(builtinCount > 0, `expected builtin requires in the tree, found ${builtinCount}`);
});
