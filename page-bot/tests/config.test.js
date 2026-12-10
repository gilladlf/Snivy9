"use strict";
// page-bot/tests/config.test.js — env-only config loading + validation.
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig, DEFAULT_PORT } = require("../config.js");

const VALID = {
	PAGE_ACCESS_TOKEN: "token-123",
	PAGE_VERIFY_TOKEN: "verify-456",
	APP_SECRET: "secret-789"
};

test("loadConfig returns trimmed values and the default port", () => {
	const cfg = loadConfig({ ...VALID });
	assert.equal(cfg.pageAccessToken, "token-123");
	assert.equal(cfg.verifyToken, "verify-456");
	assert.equal(cfg.appSecret, "secret-789");
	assert.equal(cfg.port, DEFAULT_PORT);
});

test("loadConfig honors PORT", () => {
	assert.equal(loadConfig({ ...VALID, PORT: "3000" }).port, 3000);
});

test("loadConfig throws listing every missing variable", () => {
	assert.throws(
		() => loadConfig({}),
		(err) => {
			assert.match(err.message, /PAGE_ACCESS_TOKEN/);
			assert.match(err.message, /PAGE_VERIFY_TOKEN/);
			assert.match(err.message, /APP_SECRET/);
			return true;
		}
	);
	assert.throws(
		() => loadConfig({ PAGE_ACCESS_TOKEN: "x", PAGE_VERIFY_TOKEN: "y" }),
		(err) => {
			assert.match(err.message, /APP_SECRET/);
			assert.doesNotMatch(err.message, /PAGE_ACCESS_TOKEN/);
			return true;
		}
	);
});

test("loadConfig treats blank strings as missing", () => {
	assert.throws(
		() => loadConfig({ ...VALID, APP_SECRET: "   " }),
		/APP_SECRET/
	);
});

test("loadConfig rejects bad PORT values", () => {
	for (const bad of ["abc", "0", "65536", "-1", "3.5"]) {
		assert.throws(() => loadConfig({ ...VALID, PORT: bad }), /PORT/);
	}
});
