"use strict";
// tests/unit/env-config.test.js
//
// .env config path (bot/envConfig.js): parsing, .env file loading (never
// overwrites an already-set variable), and applying environment overrides
// to a loaded config.json object (env wins, config.json is the fallback).
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { installStubs } = require("../helpers/stub-deps");
installStubs();

const { loadEnvFile, applyEnvOverrides, parseEnvText } = require("../../bot/envConfig");

test("parseEnvText handles comments, quotes, export prefix, and skips junk", () => {
	const parsed = parseEnvText([
		"# a comment",
		"",
		"MIDJOURNEY_API_KEY=key-123",
		"MONGODB_URI=\"mongodb://localhost:27017/bot\"",
		"export BOT_PREFIX=!",
		"BAD LINE WITHOUT EQUALS",
		"EMPTY=",
		"  SPACED =  spaced value  "
	].join("\n"));
	assert.equal(parsed.MIDJOURNEY_API_KEY, "key-123");
	assert.equal(parsed.MONGODB_URI, "mongodb://localhost:27017/bot");
	assert.equal(parsed.BOT_PREFIX, "!");
	assert.equal(parsed.EMPTY, "");
	assert.equal(parsed.SPACED, "spaced value");
	assert.equal(parsed["BAD LINE WITHOUT EQUALS"], undefined);
});

test("loadEnvFile reads a .env file and never overwrites existing variables", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goatbot-env-"));
	const envPath = path.join(dir, ".env");
	fs.writeFileSync(envPath, "TEST_GOATBOT_KEY=from-file\nTEST_GOATBOT_OTHER=other\n");
	process.env.TEST_GOATBOT_KEY = "already-set";
	try {
		const values = loadEnvFile(envPath);
		assert.equal(values.TEST_GOATBOT_KEY, "from-file");
		assert.equal(process.env.TEST_GOATBOT_KEY, "already-set");
		assert.equal(process.env.TEST_GOATBOT_OTHER, "other");
	} finally {
		delete process.env.TEST_GOATBOT_KEY;
		delete process.env.TEST_GOATBOT_OTHER;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("loadEnvFile returns {} for a missing file and never throws", () => {
	const values = loadEnvFile(path.join(os.tmpdir(), "goatbot-does-not-exist-12345.env"));
	assert.deepEqual(values, {});
});

test("applyEnvOverrides maps env vars onto config keys; env wins", () => {
	const config = {
		prefix: "!",
		midjourney: { apiKey: "from-config" },
		database: { uriMongodb: "mongodb://config/db" },
		dashBoard: { port: 3000 }
	};
	applyEnvOverrides(config, {
		MIDJOURNEY_API_KEY: "from-env",
		MONGODB_URI: "mongodb://env/db",
		E2EE_BRIDGE_API_KEY: "e2ee-env",
		MQTT_BROKER_URL: "mqtt://env-broker:1883",
		DASHBOARD_PORT: "4000",
		BOT_PREFIX: "#"
	});
	assert.equal(config.midjourney.apiKey, "from-env");
	assert.equal(config.database.uriMongodb, "mongodb://env/db");
	assert.equal(config.e2eeBridge.apiKey, "e2ee-env");
	assert.equal(config.mqttBridge.url, "mqtt://env-broker:1883");
	assert.equal(config.dashBoard.port, 4000);
	assert.equal(config.prefix, "#");
});

test("applyEnvOverrides leaves config untouched when env is empty", () => {
	const config = { prefix: "!", midjourney: { apiKey: "keep-me" } };
	applyEnvOverrides(config, {});
	assert.equal(config.prefix, "!");
	assert.equal(config.midjourney.apiKey, "keep-me");
	assert.equal(config.mqttBridge, undefined);
});

test("applyEnvOverrides ignores an invalid DASHBOARD_PORT", () => {
	const config = { dashBoard: { port: 3000 } };
	applyEnvOverrides(config, { DASHBOARD_PORT: "not-a-port" });
	assert.equal(config.dashBoard.port, 3000);
	applyEnvOverrides(config, { DASHBOARD_PORT: "0" });
	assert.equal(config.dashBoard.port, 3000);
});
