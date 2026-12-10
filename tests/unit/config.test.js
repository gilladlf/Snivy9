"use strict";
// tests/unit/config.test.js
//
// Config load + validation: config.json SHIPS in the repo (fully sanitized —
// placeholders only, no real keys or UIDs) and account.txt NEVER ships (it
// holds live Facebook session cookies). They are auto-created from embedded
// defaults (bot/login/defaultConfig.js, bot/login/defaultAccount.js) only if
// missing. These tests cover the
// embedded default (parses, required fields, no secrets), configCommands.json,
// invalid JSON rejection, configHelper.saveConfig validation, the absence
// of credential files in the tree, and the .gitignore entries.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: false });

const { defaultConfig, getDefaultConfig } = require(path.join(ROOT, "bot/login/defaultConfig.js"));

function readJson(file) {
	return JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
}

test("embedded default config parses and has the required fields", () => {
	const cfg = getDefaultConfig();
	assert.strictEqual(typeof cfg.prefix, "string");
	assert.ok(cfg.prefix.length > 0, "prefix must be non-empty");
	assert.strictEqual(typeof cfg.language, "string");
	assert.ok(cfg.language.length > 0, "language must be non-empty");
	for (const key of ["adminBot", "master", "devUsers", "premiumUsers"])
		assert.ok(Array.isArray(cfg[key]), `${key} must be an array`);
	assert.strictEqual(cfg.antiInbox, false, "antiInbox stays off so non-E2EE 1:1 works");
	assert.ok(["json", "sqlite", "mongodb"].includes(cfg.database.type), "database.type must be known");
	assert.strictEqual(typeof cfg.timeZone, "string");
	assert.strictEqual(cfg.e2eeBridge.enabled, true, "E2EE bridge is on by default — setup-vps.sh starts the bridge and wires the bot");
});

test("embedded default config midjourney section has no defaulted API key", () => {
	const cfg = getDefaultConfig();
	assert.ok(cfg.midjourney, "midjourney section exists");
	assert.strictEqual(typeof cfg.midjourney.apiUrl, "string");
	assert.ok(cfg.midjourney.apiUrl.length > 0, "apiUrl has a default");
	assert.strictEqual(cfg.midjourney.apiKey, "", "apiKey must default to empty — never a real key");
});

test("embedded default config carries no secrets (sanitized)", () => {
	const cfg = getDefaultConfig();
	const fb = cfg.facebookAccount || {};
	assert.ok(!("email" in fb), "facebookAccount must not have an email field (cookie-only login)");
	assert.ok(!("password" in fb), "facebookAccount must not have a password field");
	assert.ok(!("twoFactorAuth" in fb) && !("totpSecret" in fb), "no 2FA secret fields");
	assert.strictEqual(cfg.notiWhenListenMqttError.telegram.botToken, "", "telegram bot token empty");
	assert.strictEqual(cfg.notiWhenListenMqttError.discordHook.webhookUrl, "", "discord webhook empty");
	assert.strictEqual(cfg.autoUptime.url, "", "autoUptime url empty");
	assert.strictEqual(cfg.database.uriMongodb, "${MONGO_URI}", "mongo URI is a placeholder, not a real URI");
	assert.strictEqual(cfg.midjourney.apiKey, "", "midjourney apiKey empty");
	assert.strictEqual(cfg.e2eeBridge.apiKey, "${E2EE_BRIDGE_API_KEY}", "bridge key is a placeholder, not a real key");
	assert.deepStrictEqual(cfg.adminBot, ["YOUR_FACEBOOK_USER_ID"], "admin UID is a placeholder — fill in your own Facebook user ID");
	assert.deepStrictEqual(cfg.master, ["YOUR_FACEBOOK_USER_ID"], "master UID is a placeholder — fill in your own Facebook user ID");
	assert.deepStrictEqual(cfg.devUsers, ["YOUR_FACEBOOK_USER_ID"], "developer UID is a placeholder");
	assert.deepStrictEqual(cfg.DEV, ["YOUR_FACEBOOK_USER_ID"], "legacy DEV UID is a placeholder");
});

test("embedded default config serializes to valid tab-indented JSON", () => {
	const raw = JSON.stringify(getDefaultConfig(), null, "\t");
	assert.deepStrictEqual(JSON.parse(raw), getDefaultConfig(), "round-trips exactly");
	assert.ok(raw.includes('\n\t"prefix"'), "uses tab indentation like the old tracked config.json");
	assert.ok(!raw.endsWith("\n"), "no trailing newline, like the old tracked config.json");
});

test("getDefaultConfig returns a fresh clone each call", () => {
	const a = getDefaultConfig();
	const b = getDefaultConfig();
	assert.notStrictEqual(a, b, "different objects");
	assert.notStrictEqual(a.database, b.database, "nested objects are cloned too");
	a.prefix = "CHANGED";
	a.database.type = "CHANGED";
	assert.strictEqual(getDefaultConfig().prefix, defaultConfig.prefix, "shared default is not mutated");
	assert.strictEqual(getDefaultConfig().database.type, defaultConfig.database.type, "shared default nested values are not mutated");
});

test("configCommands.json parses", () => {
	const cfg = readJson("configCommands.json");
	assert.strictEqual(typeof cfg, "object");
	assert.ok(cfg !== null);
});

test("invalid JSON is rejected", () => {
	assert.throws(() => JSON.parse("{not json"), SyntaxError);
	assert.throws(() => JSON.parse('{"prefix": }'), SyntaxError);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goat-config-test-"));
	try {
		const bad = path.join(dir, "config.json");
		fs.writeFileSync(bad, "{broken");
		assert.throws(() => JSON.parse(fs.readFileSync(bad, "utf8")), SyntaxError);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("configHelper.saveConfig validates and writes", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goat-config-test-"));
	const target = path.join(dir, "config.json");
	const prevDirConfig = global.client.dirConfig;
	global.client.dirConfig = target;
	try {
		const helper = withUnrefedTimers(() => require(path.join(ROOT, "func", "configHelper.js")));
		assert.throws(() => helper.saveConfig(null), /Invalid config object/);
		assert.throws(() => helper.saveConfig("nope"), /Invalid config object/);
		assert.throws(() => helper.saveConfig({}), /missing required fields/);
		assert.throws(() => helper.saveConfig({ prefix: "-" }), /missing required fields/);
		assert.throws(() => helper.saveConfig({ language: "en" }), /missing required fields/);
		const ok = helper.saveConfig({ prefix: "-", language: "en" }, true);
		assert.strictEqual(ok, true, "immediate save returns true");
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, "utf8")), { prefix: "-", language: "en" });
		assert.deepStrictEqual(helper.getConfig(), { prefix: "-", language: "en" });
	} finally {
		global.client.dirConfig = prevDirConfig;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("config.json ships sanitized; account.txt never ships; backup accounts stay out", () => {
	assert.ok(fs.existsSync(path.join(ROOT, "config.json")), "config.json ships in the repo");
	for (const forbidden of ["account.txt", "account2.txt", "account3.txt", ".session_secret"])
		assert.ok(!fs.existsSync(path.join(ROOT, forbidden)), `${forbidden} must not exist in the tree`);
	for (const gone of ["account.txt.example", "account2.txt.example", "account3.txt.example", "config.example.json"])
		assert.ok(!fs.existsSync(path.join(ROOT, gone)), `${gone} was deleted — no *.example templates ship`);
	assert.ok(!fs.existsSync(path.join(ROOT, "bot/login/connectSocketIO.example.js")),
		"connectSocketIO.example.js was deleted");
	// The shipped config is fully sanitized: it deep-equals the embedded
	// default (placeholders only — no real keys, no real UIDs). Secrets
	// come from .env / environment variables instead (bot/envConfig.js).
	const shippedConfig = readJson("config.json");
	assert.deepStrictEqual(shippedConfig, getDefaultConfig(), "shipped config.json equals the sanitized embedded default");
	assert.strictEqual(shippedConfig.midjourney.apiKey, "", "shipped config carries no Midjourney key");
	assert.deepStrictEqual(shippedConfig.master, ["YOUR_FACEBOOK_USER_ID"], "shipped config has a placeholder master UID");
	const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
	for (const pattern of ["account.txt", "account2.txt", "account3.txt", ".session_secret"])
		assert.ok(gitignore.includes(pattern), `.gitignore must cover ${pattern}`);
	const lines = gitignore.split("\n").map(l => l.trim());
	assert.ok(!lines.includes("config.json"), ".gitignore must not ignore the shipped sanitized config.json");
	assert.ok(!gitignore.includes("config.example.json"), ".gitignore must not reference the deleted template");
	assert.ok(!gitignore.includes("account.txt.example"), ".gitignore must not reference the deleted template");
});

test("package.json: Node >= 22, no removed deps, npm test wired", () => {
	const pkg = readJson("package.json");
	assert.ok(String(pkg.engines.node).includes("22"), `engines.node must require 22, got ${pkg.engines.node}`);
	assert.ok(!("javascript-obfuscator" in (pkg.devDependencies || {})), "javascript-obfuscator removed");
	assert.ok(!("qrcode-reader" in (pkg.dependencies || {})), "qrcode-reader removed");
	for (const builtin of ["fs", "path", "crypto", "https", "stream", "child_process", "os"])
		assert.ok(!(builtin in pkg.dependencies), `bogus builtin pseudo-dep ${builtin} must be gone`);
	assert.ok(pkg.scripts.postinstall && pkg.scripts.postinstall.includes("--prefix Ariyan"),
		"postinstall must install Ariyan deps");
	assert.ok(pkg.scripts.test && pkg.scripts.test.includes("node --test"),
		`npm test must run node --test, got ${pkg.scripts.test}`);
});
