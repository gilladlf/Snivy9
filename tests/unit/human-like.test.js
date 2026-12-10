"use strict";
// tests/unit/human-like.test.js
//
// Human-like behavior (2026-11-21, after Meta detected automation):
// - computeTypingDuration (utils.js): the typing indicator shows for
//   about as long as typing the outgoing reply would take (~50
//   chars/sec with ±20% jitter, min 1s, capped at maxMs).
// - computeReplyDelay bounds are covered in tests/unit/handlers.test.js;
//   the dispatch wiring (delay applies to command + bare-prefix replies,
//   never to non-command traffic) is covered in tests/e2e/dispatch.test.js.
const { test } = require("node:test");
const assert = require("node:assert");

const { installStubs } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals } = require("../helpers/globals");
setupGlobals({ useRealUtils: true });

test("computeTypingDuration: empty/short replies get the 1s floor", () => {
	const { computeTypingDuration } = global.utils;
	assert.strictEqual(typeof computeTypingDuration, "function");
	assert.strictEqual(computeTypingDuration("", {}, () => 0), 1000);
	assert.strictEqual(computeTypingDuration("hi", {}, () => 0), 1000, "2 chars = 40ms, clamped to the 1s floor");
	assert.strictEqual(computeTypingDuration(null, {}, () => 0), 1000, "non-string body");
});

test("computeTypingDuration: scales ~50 chars/sec with ±20% jitter", () => {
	const { computeTypingDuration } = global.utils;
	// 100 chars = 2000ms base; jitter 0.8x-1.2x.
	assert.strictEqual(computeTypingDuration("x".repeat(100), {}, () => 0), 1600);
	assert.strictEqual(computeTypingDuration("x".repeat(100), {}, () => 1), 2400);
	assert.strictEqual(computeTypingDuration("x".repeat(100), {}, () => 0.5), 2000);
	// 50 chars = 1000ms base; low jitter would dip below the floor.
	assert.strictEqual(computeTypingDuration("x".repeat(50), {}, () => 0), 1000, "800ms clamped to the 1s floor");
	assert.strictEqual(computeTypingDuration("x".repeat(50), {}, () => 1), 1200);
});

test("computeTypingDuration: long replies hit the maxMs cap", () => {
	const { computeTypingDuration } = global.utils;
	assert.strictEqual(computeTypingDuration("x".repeat(500), {}, () => 1), 4000, "10000ms clamped to the 4000ms default cap");
	assert.strictEqual(computeTypingDuration("x".repeat(500), { maxMs: 2000 }, () => 1), 2000, "custom cap honoured");
	assert.strictEqual(computeTypingDuration("x".repeat(500), { maxMs: 2000 }, () => 0), 2000);
	// 500 random samples never leave [1000, 4000].
	for (let i = 0; i < 500; i++) {
		const d = computeTypingDuration("x".repeat(120));
		assert.ok(d >= 1000 && d <= 4000, `duration ${d} out of bounds`);
	}
});
