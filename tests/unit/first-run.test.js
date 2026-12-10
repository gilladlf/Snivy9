"use strict";
// tests/unit/first-run.test.js
//
// First-run auto-create (fallback): config.json and account.txt normally
// SHIP in the repo, but if either is missing the bot creates it from the
// embedded defaults and exits so the operator can edit it (Goat.js creates
// config.json on run 1; login.js creates account.txt on run 2; run 3 starts
// the bot). These tests exercise
// the actual create functions (bot/login/defaultConfig.js,
// bot/login/defaultAccount.js) in temp directories — never the real tree
// root — and prove existing files are left untouched byte-for-byte.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const { getDefaultConfig, ensureConfigFile } = require(path.join(ROOT, "bot/login/defaultConfig.js"));
const { accountTemplate, createAccountFile } = require(path.join(ROOT, "bot/login/defaultAccount.js"));

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "goat-first-run-"));
}

function cleanup(dir) {
	fs.rmSync(dir, { recursive: true, force: true });
}

test("missing config.json is created from the embedded default", () => {
	const dir = tmpDir();
	try {
		const target = path.join(dir, "config.json");
		assert.strictEqual(ensureConfigFile(target), true, "reports the file was created");
		assert.ok(fs.existsSync(target), "config.json now exists");
		const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
		assert.deepStrictEqual(parsed, getDefaultConfig(), "created file matches the embedded default exactly");
		assert.strictEqual(parsed.prefix, "-", "prefix is -");
		assert.strictEqual(parsed.language, "en", "language is en");
		assert.strictEqual(parsed.database.type, "json", "database.type is json (zero-setup default)");
		assert.strictEqual(parsed.database.uriMongodb, "${MONGO_URI}", "mongo URI stays a placeholder");
		assert.strictEqual(parsed.midjourney.apiKey, "", "midjourney apiKey is empty");
		assert.strictEqual(parsed.e2eeBridge.enabled, true, "E2EE bridge is on by default");
		assert.strictEqual(parsed.e2eeBridge.apiKey, "${E2EE_BRIDGE_API_KEY}", "bridge key stays a placeholder");
		const raw = fs.readFileSync(target, "utf8");
		assert.ok(raw.includes('\n\t"prefix"'), "written with tab indentation like the old tracked file");
	} finally {
		cleanup(dir);
	}
});

test("existing config.json is left untouched byte-for-byte", () => {
	const dir = tmpDir();
	try {
		const target = path.join(dir, "config.json");
		const sentinel = '{\n\t"prefix": "!",\n\t"language": "vi"\n}\n';
		fs.writeFileSync(target, sentinel);
		assert.strictEqual(ensureConfigFile(target), false, "reports the file already existed");
		assert.strictEqual(fs.readFileSync(target, "utf8"), sentinel, "existing file is untouched");
		assert.strictEqual(ensureConfigFile(target), false, "second call is still a no-op");
	} finally {
		cleanup(dir);
	}
});

test("missing account.txt is created with format docs + security note", () => {
	const dir = tmpDir();
	try {
		const target = path.join(dir, "account.txt");
		assert.strictEqual(createAccountFile(target), true, "reports the file was created");
		assert.ok(fs.existsSync(target), "account.txt now exists");
		const content = fs.readFileSync(target, "utf8");
		assert.strictEqual(content, accountTemplate, "created file matches the embedded template exactly");
		assert.ok(content.includes("c_user"), "documents the cookie format");
		assert.ok(content.includes("EAAAA"), "documents the token format");
		assert.ok(content.includes("Netscape"), "documents the Netscape format");
		assert.ok(content.includes("SECURITY"), "carries the security note");
		assert.ok(content.includes("never commit"), "warns never to commit the file");
		assert.ok(!content.includes("example"), "no reference to any deleted example file");
	} finally {
		cleanup(dir);
	}
});

test("existing account.txt is left untouched byte-for-byte", () => {
	const dir = tmpDir();
	try {
		const target = path.join(dir, "account.txt");
		const sentinel = "c_user=111; xs=222; sb=333\n";
		fs.writeFileSync(target, sentinel);
		assert.strictEqual(createAccountFile(target), false, "reports the file already existed");
		assert.strictEqual(fs.readFileSync(target, "utf8"), sentinel, "existing session file is untouched");
	} finally {
		cleanup(dir);
	}
});

test("account template carries no real credentials", () => {
	assert.ok(!/c_user=[^.;\s]{4,}/.test(accountTemplate), "no real c_user value in the template");
	assert.ok(!/EAAAA[A-Za-z0-9]{4,}/.test(accountTemplate), "no real token in the template");
	assert.ok(accountTemplate.includes("c_user=..."), "cookie placeholders use ...");
	assert.ok(accountTemplate.includes("EAAAA..."), "token placeholder uses ...");
});

test("fresh-clone sequence: config first, then account, both independent", () => {
	const dir = tmpDir();
	try {
		const configPath = path.join(dir, "config.json");
		const accountPath = path.join(dir, "account.txt");
		// Run 1 (Goat.js): only config.json is created.
		assert.strictEqual(ensureConfigFile(configPath), true);
		assert.ok(!fs.existsSync(accountPath), "account.txt is NOT created by the config step");
		// Run 2 (login.js): only account.txt is created.
		assert.strictEqual(createAccountFile(accountPath), true);
		assert.ok(fs.existsSync(configPath) && fs.existsSync(accountPath), "both files now exist");
		// Run 3: both exist, both create calls are no-ops.
		assert.strictEqual(ensureConfigFile(configPath), false);
		assert.strictEqual(createAccountFile(accountPath), false);
	} finally {
		cleanup(dir);
	}
});
