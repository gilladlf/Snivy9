"use strict";
// tests/unit/e2ee-fallback.test.js
//
// E2EE fallback on the REAL send path (Ariyan/src/apis/sendMessage.js):
// plaintext sends into flagged E2EE threads fail fast with a distinct
// E2EE_THREAD error — never a generic failure, never a network attempt.
// Also covers the CANNOT_REPLY branch, send-failure detection (an
// E2EE-text error marks the thread and skips the MQTT fallback), and the
// negative case (unflagged threads attempt the send).
//
// No network: defaultFuncs.post is a mock that records calls, and the
// fail-fast tests assert it is never called.
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { ROOT } = require("../helpers/globals");
const { evalFunction, readSource } = require("../helpers/extract");

const SimpleCache = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "utils", "cache.js")));
const sendMessageFactory = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "sendMessage.js")));
const isE2EEMod = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "isE2EEThread.js")));
const { getCachedE2EE, markE2EE } = isE2EEMod;

function makeCtx() {
	return {
		userID: "999",
		clientID: "test-client",
		jar: {},
		cache: new SimpleCache(),
		globalOptions: { simulateTyping: false },
		validator: {
			isValidMessage: () => true,
			validateIDArray: () => true,
			isValidThreadID: () => true
		}
	};
}

function makeHarness({ isGroup = false, postImpl = null, mqttImpl = null } = {}) {
	const calls = { post: [], mqtt: [] };
	const defaultFuncs = {
		post: async (...args) => {
			calls.post.push(args);
			if (postImpl) return postImpl(...args);
			throw new Error("defaultFuncs.post not stubbed for this test");
		},
		postFormData: async () => ({ statusCode: 200, body: {} }),
		get: async () => ({ statusCode: 200, body: {} })
	};
	const api = {
		getThreadInfo: async (id) => ({ threadID: String(id), isGroup }),
		sendTypingIndicator: async () => {}
	};
	if (mqttImpl) {
		api.sendMessageMqtt = async (...args) => {
			calls.mqtt.push(args);
			return mqttImpl(...args);
		};
	}
	const ctx = makeCtx();
	const sendMessage = sendMessageFactory(defaultFuncs, api, ctx);
	return { sendMessage, api, ctx, calls };
}

test("plaintext send into a flagged E2EE thread throws E2EE_THREAD (no network)", async () => {
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false });
	markE2EE(ctx, "111", true);
	assert.strictEqual(getCachedE2EE(ctx, "111"), true);
	await assert.rejects(
		sendMessage("hello", "111"),
		(err) => {
			assert.strictEqual(err.name, "E2EE_THREAD");
			assert.match(err.message, /end-to-end encrypted/);
			return true;
		});
	assert.strictEqual(calls.post.length, 0, "fail-fast must run before any network attempt");
});

test("canReply=false with an encryption reason throws E2EE_THREAD and marks the thread", async () => {
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false });
	ctx.cache.set("thread_222", { canReply: false, cannotReplyReason: "ENCRYPTED_THREAD" });
	await assert.rejects(sendMessage("hello", "222"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		return true;
	});
	assert.strictEqual(calls.post.length, 0);
	assert.strictEqual(getCachedE2EE(ctx, "222"), true, "thread is now marked E2EE");
});

test("canReply=false with a non-encryption reason throws CANNOT_REPLY", async () => {
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false });
	ctx.cache.set("thread_333", { canReply: false, cannotReplyReason: "BLOCKED_BY_USER" });
	await assert.rejects(sendMessage("hello", "333"), (err) => {
		assert.strictEqual(err.name, "CANNOT_REPLY");
		assert.match(err.message, /BLOCKED_BY_USER/);
		return true;
	});
	assert.strictEqual(calls.post.length, 0);
	assert.strictEqual(getCachedE2EE(ctx, "333"), null, "non-E2EE reason must not mark the thread");
});

test("unflagged 1:1 thread attempts the send (generic failure stays generic)", async () => {
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		postImpl: async () => { throw new Error("network down"); }
	});
	await assert.rejects(sendMessage("hello", "444"), (err) => {
		assert.strictEqual(err.name, "Error", "generic failure must not be renamed");
		assert.strictEqual(err.message, "network down");
		return true;
	});
	assert.strictEqual(calls.post.length, 1, "the send was attempted");
	assert.strictEqual(getCachedE2EE(ctx, "444"), null, "generic failure must not mark the thread");
});

test("E2EE-text send failure throws E2EE_THREAD, marks the thread, skips MQTT fallback", async () => {
	let mqttCalls = 0;
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		postImpl: async () => { throw new Error("Send failed: message is end-to-end encrypted"); },
		mqttImpl: async () => { mqttCalls++; return { messageID: "mid.mqtt" }; }
	});
	await assert.rejects(sendMessage("hello", "555"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		assert.match(err.message, /end-to-end encrypted/);
		return true;
	});
	assert.strictEqual(calls.post.length, 1);
	assert.strictEqual(mqttCalls, 0, "MQTT fallback must be skipped for E2EE failures");
	assert.strictEqual(getCachedE2EE(ctx, "555"), true, "thread marked E2EE after the failure");
	// And the NEXT send to the same thread now fails fast with no network.
	await assert.rejects(sendMessage("hello again", "555"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		return true;
	});
	assert.strictEqual(calls.post.length, 1, "second send failed fast before any network attempt");
});

test("isE2EESendError matches E2EE text only (real function source)", () => {
	const src = readSource("Ariyan/src/apis/sendMessage.js");
	// isE2EESendError reads the module-scope E2EE_ERROR_RE — extract the
	// REAL regex from the source (not a copy) so the test tracks the code.
	const match = src.match(/const E2EE_ERROR_RE = (\/.*\/[a-z]*);/);
	assert.ok(match, "E2EE_ERROR_RE must exist in sendMessage.js");
	const E2EE_ERROR_RE = eval(match[1]); // eslint-disable-line no-eval
	const isE2EESendError = evalFunction(src, "isE2EESendError", { E2EE_ERROR_RE });
	assert.strictEqual(isE2EESendError(new Error("this thread is end-to-end encrypted")), true);
	assert.strictEqual(isE2EESendError(new Error("E2EE required")), true);
	assert.strictEqual(isE2EESendError(new Error("message encrypted")), true);
	assert.strictEqual(isE2EESendError(new Error("network down")), false);
	assert.strictEqual(isE2EESendError(new Error("temporarily blocked")), false);
	assert.strictEqual(isE2EESendError(null), false);
	assert.strictEqual(isE2EESendError(undefined), false);
});

test("failFastIfE2EE never blocks group threads or arrays (real function source)", () => {
	const src = readSource("Ariyan/src/apis/sendMessage.js");
	const failFastIfE2EE = evalFunction(src, "failFastIfE2EE", { getCachedE2EE, markE2EE });
	const ctx = makeCtx();
	markE2EE(ctx, "666", true);
	// Group thread: no throw even though the cache says E2EE.
	assert.doesNotThrow(() => failFastIfE2EE(ctx, "666", false));
	// Array of threadIDs: no throw.
	assert.doesNotThrow(() => failFastIfE2EE(ctx, ["666"], true));
	// 1:1 flagged thread: throws E2EE_THREAD.
	assert.throws(() => failFastIfE2EE(ctx, "666", true), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		return true;
	});
});
