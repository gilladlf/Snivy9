"use strict";
// tests/unit/send-queue.test.js
//
// Send queue + error backoff (Ariyan/src/utils/antiSuspension.js — the core
// agent's ad-hoc /tmp/test-antisuspension.js, re-created here as repo
// tests) and the priority MessageQueue (func/messageQueue.js).
const { test, after } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { ROOT } = require("../helpers/globals");

const { AntiSuspension } = withUnrefedTimers(() =>
	require(path.join(ROOT, "Ariyan", "src", "utils", "antiSuspension.js")));
const MessageQueue = withUnrefedTimers(() =>
	require(path.join(ROOT, "func", "messageQueue.js")));

const as = withUnrefedTimers(() => new AntiSuspension());
after(() => { as.destroy(); });

test("enqueueForThread serializes one thread, runs other threads concurrently", async () => {
	const order = [];
	let concurrent = 0, maxConcurrent = 0;
	const job = (name, ms) => async () => {
		concurrent++;
		maxConcurrent = Math.max(maxConcurrent, concurrent);
		order.push(name + "-start");
		await new Promise((r) => setTimeout(r, ms));
		order.push(name + "-end");
		concurrent--;
		return name;
	};
	const results = await Promise.all([
		as.enqueueForThread("T1", job("a", 30)),
		as.enqueueForThread("T1", job("b", 10)),
		as.enqueueForThread("T2", job("c", 20)) // different thread: runs concurrently
	]);
	assert.deepStrictEqual(results, ["a", "b", "c"]);
	assert.deepStrictEqual(order, ["a-start", "c-start", "c-end", "a-end", "b-start", "b-end"],
		"T1 jobs strictly serialized, T2 ran concurrently: " + order.join(","));
	assert.ok(maxConcurrent >= 2, "cross-thread jobs overlap");
});

test("enqueueForThread: a failing send does not stall the queue", async () => {
	await assert.rejects(
		as.enqueueForThread("T3", async () => { throw new Error("boom"); }),
		/boom/);
	const afterFailure = await as.enqueueForThread("T3", async () => "recovered");
	assert.strictEqual(afterFailure, "recovered");
});

test("enqueueForThread: queue map prunes itself after draining", async () => {
	await as.enqueueForThread("T4", async () => "done");
	await new Promise((r) => setTimeout(r, 10));
	assert.strictEqual(as.sendQueues.size, 0, "sendQueues should drain to empty");
});

test("recordSendError: exponential backoff 1s/2s/4s, capped at 30s", () => {
	as.recordSendError("T9");
	let entry = as.threadErrorBackoff.get("T9");
	assert.strictEqual(entry.failures, 1);
	assert.ok(entry.until - Date.now() > 800 && entry.until - Date.now() <= 1000, "1st backoff ~1s");
	as.recordSendError("T9");
	entry = as.threadErrorBackoff.get("T9");
	assert.strictEqual(entry.failures, 2);
	assert.ok(entry.until - Date.now() > 1800 && entry.until - Date.now() <= 2000, "2nd backoff ~2s");
	as.recordSendError("T9");
	entry = as.threadErrorBackoff.get("T9");
	assert.strictEqual(entry.failures, 3);
	assert.ok(entry.until - Date.now() > 3800 && entry.until - Date.now() <= 4000, "3rd backoff ~4s");
	for (let i = 0; i < 6; i++) as.recordSendError("T9");
	entry = as.threadErrorBackoff.get("T9");
	assert.ok(entry.until - Date.now() <= 30000, "backoff capped at 30s");
	as.recordSendSuccess("T9");
	assert.ok(!as.threadErrorBackoff.has("T9"), "success clears backoff");
});

test("error backoff: _applyErrorBackoff waits, then success clears it", async () => {
	as.threadErrorBackoff.set("T8", { failures: 1, until: Date.now() + 120 });
	const t0 = Date.now();
	await as._applyErrorBackoff("T8");
	assert.ok(Date.now() - t0 >= 110, "backoff waited ~120ms");
	as.recordSendSuccess("T8");
	assert.ok(!as.threadErrorBackoff.has("T8"), "success clears backoff");
	const t1 = Date.now();
	await as._applyErrorBackoff("T8");
	assert.ok(Date.now() - t1 < 50, "no backoff after success");
});

test("getConfig advertises the queue + backoff features", () => {
	const config = as.getConfig();
	assert.strictEqual(config.features.perThreadSendQueue, true);
	assert.strictEqual(config.features.errorBackoff, true);
});

test("MessageQueue: priority order, dedup, stats", async () => {
	const queue = new MessageQueue({ processingDelay: 5, batchSize: 10, maxConcurrent: 1 });
	const seen = [];
	queue.on("message", (msg) => seen.push(msg.body));
	// Pause so all three enqueue before processing starts (else the first
	// enqueue starts the loop immediately and order is arrival order).
	queue.pause();
	assert.strictEqual(queue.enqueue({ threadID: "t1", senderID: "u1", body: "low" }, 5), true);
	assert.strictEqual(queue.enqueue({ threadID: "t1", senderID: "u1", body: "high" }, 1), true);
	assert.strictEqual(queue.enqueue({ threadID: "t1", senderID: "u1", body: "mid" }, 3), true);
	// Exact duplicate inside the dedup window is rejected.
	assert.strictEqual(queue.enqueue({ threadID: "t1", senderID: "u1", body: "high" }, 1), false);
	queue.resume();
	const deadline = Date.now() + 3000;
	while (seen.length < 3 && Date.now() < deadline)
		await new Promise((r) => setTimeout(r, 20));
	assert.deepStrictEqual(seen, ["high", "mid", "low"], "highest priority first");
	const stats = queue.getStats();
	assert.strictEqual(stats.processed, 3);
	assert.strictEqual(stats.totalQueued, 0);
});
