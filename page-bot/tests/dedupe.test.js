"use strict";
// page-bot/tests/dedupe.test.js — SeenCache TTL + max-size behavior.
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SeenCache } = require("../dedupe.js");

test("SeenCache records and reports keys", () => {
	const seen = new SeenCache();
	assert.equal(seen.has("a"), false);
	seen.add("a");
	assert.equal(seen.has("a"), true);
	assert.equal(seen.size, 1);
});

test("SeenCache expires entries after the TTL", async () => {
	const seen = new SeenCache({ ttlMs: 5 });
	seen.add("a");
	assert.equal(seen.has("a"), true);
	await new Promise((resolve) => setTimeout(resolve, 15));
	assert.equal(seen.has("a"), false);
});

test("SeenCache evicts the oldest entry past maxSize", () => {
	const seen = new SeenCache({ maxSize: 2 });
	seen.add("a");
	seen.add("b");
	seen.add("c");
	assert.equal(seen.has("a"), false);
	assert.equal(seen.has("b"), true);
	assert.equal(seen.has("c"), true);
	assert.equal(seen.size, 2);
});
