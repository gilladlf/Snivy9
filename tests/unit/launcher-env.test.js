'use strict';

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { readEnvValue } = require("../../bot/envFile.js");

function writeTmp(content) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "envfile-"));
	const file = path.join(dir, ".env");
	fs.writeFileSync(file, content);
	return file;
}

describe("readEnvValue", () => {
	it("reads a plain KEY=VALUE line", () => {
		const file = writeTmp("BRIDGE_API_KEY=abc123\nBRIDGE_PORT=8083\n");
		assert.equal(readEnvValue(file, "BRIDGE_API_KEY"), "abc123");
		assert.equal(readEnvValue(file, "BRIDGE_PORT"), "8083");
	});

	it("skips comments and blank lines", () => {
		const file = writeTmp("# comment\n\nBRIDGE_API_KEY=xyz\n");
		assert.equal(readEnvValue(file, "BRIDGE_API_KEY"), "xyz");
	});

	it("strips surrounding quotes", () => {
		const file = writeTmp("A=\"quoted\"\nB='single'\n");
		assert.equal(readEnvValue(file, "A"), "quoted");
		assert.equal(readEnvValue(file, "B"), "single");
	});

	it("keeps '=' inside the value (splits on the first '=')", () => {
		const file = writeTmp("KEY=ab==cd\n");
		assert.equal(readEnvValue(file, "KEY"), "ab==cd");
	});

	it("handles an 'export ' prefix", () => {
		const file = writeTmp("export KEY=value\n");
		assert.equal(readEnvValue(file, "KEY"), "value");
	});

	it("returns undefined for a missing key", () => {
		const file = writeTmp("OTHER=1\n");
		assert.equal(readEnvValue(file, "NOPE"), undefined);
	});

	it("returns undefined for a missing file and never throws", () => {
		assert.equal(readEnvValue("/nonexistent-dir-xyz/.env", "KEY"), undefined);
	});
});
