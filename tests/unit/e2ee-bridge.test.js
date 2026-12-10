"use strict";
// tests/unit/e2ee-bridge.test.js
//
// E2EE bridge bot-side wiring (CHANGES.md §18):
//   - sendMessage routes cached-E2EE 1:1 threads to ctx.e2eeBridge (text
//     only, skipping Mercury entirely), falls back on NOT_E2EE, retries
//     once on SEND_TIMEOUT, and retries once via the bridge when the
//     normal path fails with an E2EE-text error.
//   - bot/e2eeBridge/poller.js polls the bridge and dispatches through
//     handlerAction with the MQTT event shape (drain, dedup, own/empty
//     skips, bridge-down backoff).
//   - bot/e2eeBridge/setup.js attaches the client only when enabled with
//     a key (placeholder ${E2EE_BRIDGE_API_KEY} expanded at the use site).
//
// No network: the bridge client is always a fake object recording calls,
// defaultFuncs.post is a mock, and no real HTTP server is spun up. The
// fake bridge errors are plain Errors with a .code — sendMessage.js checks
// err.code duck-typed, so fakes and the real BridgeClientError behave the
// same; one test uses the real class to prove it.
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { ROOT } = require("../helpers/globals");

// Silence the poller/setup log lines (they fall back to console when
// global.utils is absent) and capture warns for assertions.
const capturedLogs = [];
global.utils = {
	log: {
		info: (...a) => capturedLogs.push(["info", ...a]),
		warn: (...a) => capturedLogs.push(["warn", ...a]),
		err: (...a) => capturedLogs.push(["err", ...a])
	}
};

const SimpleCache = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "utils", "cache.js")));
const sendMessageFactory = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "sendMessage.js")));
const isE2EEMod = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "isE2EEThread.js")));
const { getCachedE2EE, markE2EE } = isE2EEMod;
const { BridgeClientError } = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "utils", "e2ee-bridge-client.js")));
const bridgeSetup = withUnrefedTimers(() => require(path.join(ROOT, "bot", "e2eeBridge", "setup.js")));
const { startPoller } = withUnrefedTimers(() => require(path.join(ROOT, "bot", "e2eeBridge", "poller.js")));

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

// Fake bridge client: scripted send() behaviour. Each entry is either a
// result object { messageId } or an Error to throw; entries are consumed in
// order, the last one repeats.
function makeFakeBridge(script) {
	const calls = [];
	let i = 0;
	return {
		calls,
		send: async (threadId, text) => {
			calls.push({ threadId, text });
			const entry = script[Math.min(i++, script.length - 1)];
			if (entry instanceof Error)
				throw entry;
			return { ok: true, messageId: entry.messageId, threadId, e2ee: true };
		}
	};
}

function bridgeError(code, message) {
	const err = new Error(message || code);
	err.code = code;
	return err;
}

function mercurySuccess(messageId) {
	return {
		statusCode: 200,
		body: { payload: { actions: [{ thread_fbid: "777", message_id: messageId, timestamp: 1234567890 }] } }
	};
}

function makeHarness({ isGroup = false, postImpl = null, bridge = null } = {}) {
	const calls = { post: [] };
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
	const ctx = makeCtx();
	if (bridge)
		ctx.e2eeBridge = bridge;
	const sendMessage = sendMessageFactory(defaultFuncs, api, ctx);
	return { sendMessage, api, ctx, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

// ---------------------------------------------------------------------------
// (a) bridge routing
// ---------------------------------------------------------------------------

test("cached-E2EE thread routes to the bridge; Mercury post is never called", async () => {
	const bridge = makeFakeBridge([{ messageId: "mid.bridge.1" }]);
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false, bridge });
	markE2EE(ctx, "111", true);

	const result = await sendMessage("hello via bridge", "111");

	assert.strictEqual(calls.post.length, 0, "Mercury post must never run on the bridge route");
	assert.strictEqual(bridge.calls.length, 1, "bridge send called once");
	assert.deepStrictEqual(bridge.calls[0], { threadId: "111", text: "hello via bridge" });
	assert.strictEqual(result.threadID, "111");
	assert.strictEqual(result.messageID, "mid.bridge.1");
	assert.strictEqual(typeof result.timestamp, "number");
	assert.strictEqual(getCachedE2EE(ctx, "111"), true, "thread stays marked E2EE");
});

test("bridge route sends text only — attachments/effects are ignored, not sent", async () => {
	const bridge = makeFakeBridge([{ messageId: "mid.bridge.2" }]);
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false, bridge });
	markE2EE(ctx, "112", true);

	// effect props are allowed by the other worker's whitelist; the bridge
	// path must ignore them (and never touch the upload path).
	const result = await sendMessage({ body: "hi", effect: "fire" }, "112");

	assert.strictEqual(bridge.calls.length, 1);
	assert.deepStrictEqual(bridge.calls[0], { threadId: "112", text: "hi" });
	assert.strictEqual(calls.post.length, 0);
	assert.strictEqual(result.messageID, "mid.bridge.2");
});

test("SEND_TIMEOUT retries once via the bridge, then reports the error", async () => {
	const bridge = makeFakeBridge([
		bridgeError("SEND_TIMEOUT", "send timed out"),
		bridgeError("SEND_TIMEOUT", "send timed out again")
	]);
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false, bridge });
	markE2EE(ctx, "113", true);

	await assert.rejects(sendMessage("hello", "113"), (err) => {
		assert.strictEqual(err.code, "SEND_TIMEOUT");
		return true;
	});
	assert.strictEqual(bridge.calls.length, 2, "exactly one retry");
	assert.strictEqual(calls.post.length, 0, "no Mercury fallback after a timeout");
});

test("SEND_TIMEOUT retry succeeding returns the bridged result", async () => {
	const bridge = makeFakeBridge([
		bridgeError("SEND_TIMEOUT", "send timed out"),
		{ messageId: "mid.bridge.retry" }
	]);
	const { sendMessage, ctx } = makeHarness({ isGroup: false, bridge });
	markE2EE(ctx, "114", true);

	const result = await sendMessage("hello", "114");
	assert.strictEqual(result.messageID, "mid.bridge.retry");
	assert.strictEqual(bridge.calls.length, 2);
});

test("other bridge errors fail closed (logged, reported, no crash, no Mercury)", async () => {
	const bridge = makeFakeBridge([bridgeError("BRIDGE_UNREACHABLE", "could not reach the bridge")]);
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false, bridge });
	markE2EE(ctx, "115", true);
	// sendMessage logs through the lib's utils.warn, which writes to
	// console.warn (not global.utils.log) — capture that.
	const warned = [];
	const origWarn = console.warn;
	console.warn = (...a) => { warned.push(a.join(" ")); };
	try {
		await assert.rejects(sendMessage("hello", "115"), (err) => {
			assert.strictEqual(err.code, "BRIDGE_UNREACHABLE");
			return true;
		});
	} finally {
		console.warn = origWarn;
	}
	assert.strictEqual(bridge.calls.length, 1, "no retry for non-timeout errors");
	assert.strictEqual(calls.post.length, 0);
	assert.ok(warned.some((line) => line.includes("BRIDGE_UNREACHABLE")), "bridge failure is logged");
});

test("real BridgeClientError (not just duck-typed fakes) drives the routing", async () => {
	const bridge = makeFakeBridge([
		new BridgeClientError("thread is not e2ee", "NOT_E2EE", 422)
	]);
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		bridge,
		postImpl: async () => mercurySuccess("mid.mercury.real")
	});
	markE2EE(ctx, "116", true);

	const result = await sendMessage("hello", "116");
	assert.strictEqual(result.messageID, "mid.mercury.real", "fell through to Mercury");
	assert.strictEqual(getCachedE2EE(ctx, "116"), false, "real NOT_E2EE unmarks the thread");
	assert.strictEqual(calls.post.length, 1);
});

// ---------------------------------------------------------------------------
// (b) no-bridge fallback — behavior exactly as today
// ---------------------------------------------------------------------------

test("cached-E2EE thread WITHOUT a bridge still fails fast with E2EE_THREAD", async () => {
	const { sendMessage, ctx, calls } = makeHarness({ isGroup: false });
	markE2EE(ctx, "211", true);
	assert.strictEqual(ctx.e2eeBridge, undefined);

	await assert.rejects(sendMessage("hello", "211"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		return true;
	});
	assert.strictEqual(calls.post.length, 0, "fail-fast runs before any network attempt");
});

test("group threads never take the bridge route even when marked + attached", async () => {
	const bridge = makeFakeBridge([{ messageId: "mid.bridge.group" }]);
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: true,
		bridge,
		postImpl: async () => mercurySuccess("mid.mercury.group")
	});
	markE2EE(ctx, "212", true); // groups are never E2EE, but even if marked...

	const result = await sendMessage("hello group", "212");
	assert.strictEqual(result.messageID, "mid.mercury.group", "group goes down the normal path");
	assert.strictEqual(bridge.calls.length, 0, "bridge never used for groups");
	assert.strictEqual(calls.post.length, 1);
});

// ---------------------------------------------------------------------------
// (c) NOT_E2EE — unmark + normal send
// ---------------------------------------------------------------------------

test("bridge NOT_E2EE unmarks the thread and the normal Mercury send runs", async () => {
	const bridge = makeFakeBridge([bridgeError("NOT_E2EE", "thread is not encrypted")]);
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		bridge,
		postImpl: async () => mercurySuccess("mid.mercury.1")
	});
	markE2EE(ctx, "311", true);

	const result = await sendMessage("hello", "311");
	assert.strictEqual(result.messageID, "mid.mercury.1");
	assert.strictEqual(bridge.calls.length, 1);
	assert.strictEqual(calls.post.length, 1, "normal send attempted after NOT_E2EE");
	assert.strictEqual(getCachedE2EE(ctx, "311"), false, "thread unmarked after NOT_E2EE");
});

// ---------------------------------------------------------------------------
// (d) E2EE send-failure retry via the bridge
// ---------------------------------------------------------------------------

test("Mercury E2EE-text failure retries once via the bridge (bridge attached)", async () => {
	const bridge = makeFakeBridge([{ messageId: "mid.bridge.retry2" }]);
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		bridge,
		postImpl: async () => { throw new Error("Send failed: message is end-to-end encrypted"); }
	});

	const result = await sendMessage("hello", "411");
	assert.strictEqual(result.messageID, "mid.bridge.retry2");
	assert.strictEqual(calls.post.length, 1, "Mercury tried first (thread was unknown)");
	assert.strictEqual(bridge.calls.length, 1, "one bridge retry after the E2EE failure");
	assert.strictEqual(getCachedE2EE(ctx, "411"), true, "thread marked E2EE");
});

test("Mercury E2EE-text failure with a failing bridge reports the ORIGINAL error", async () => {
	const bridge = makeFakeBridge([bridgeError("BRIDGE_NOT_READY", "bridge is starting")]);
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		bridge,
		postImpl: async () => { throw new Error("Send failed: message is end-to-end encrypted"); }
	});

	await assert.rejects(sendMessage("hello", "412"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD", "caller sees E2EE_THREAD, not the bridge code");
		assert.match(err.message, /end-to-end encrypted/);
		return true;
	});
	assert.strictEqual(calls.post.length, 1);
	assert.strictEqual(bridge.calls.length, 1);
	assert.strictEqual(getCachedE2EE(ctx, "412"), true);
});

test("Mercury E2EE-text failure WITHOUT a bridge is E2EE_THREAD as today", async () => {
	const { sendMessage, ctx, calls } = makeHarness({
		isGroup: false,
		postImpl: async () => { throw new Error("Send failed: message is end-to-end encrypted"); }
	});

	await assert.rejects(sendMessage("hello", "413"), (err) => {
		assert.strictEqual(err.name, "E2EE_THREAD");
		return true;
	});
	assert.strictEqual(calls.post.length, 1);
	assert.strictEqual(getCachedE2EE(ctx, "413"), true);
});

// ---------------------------------------------------------------------------
// (e) poller
// ---------------------------------------------------------------------------

function makeFakePollClient(script) {
	// script: array of { messages: [...] } or Error, one per messages() call.
	const calls = [];
	let i = 0;
	return {
		calls,
		messages: async (since, limit) => {
			calls.push({ since, limit });
			const entry = script[Math.min(i++, script.length - 1)];
			if (entry instanceof Error)
				throw entry;
			return { ok: true, messages: entry.messages || [] };
		}
	};
}

function makeBotApi(botID = "999") {
	return {
		getCurrentUserID: () => botID,
		ctx: makeCtx()
	};
}

test("poller drains on startup without dispatching, then dispatches new messages", async () => {
	const old = [
		{ id: "m1", threadId: "111", sender: "222", senderName: "A", text: "old hello", timestamp: 1000, isE2EE: true },
		{ id: "m2", threadId: "111", sender: "222", senderName: "A", text: "old again", timestamp: 2000, isE2EE: true }
	];
	const fresh = [
		{ id: "m3", threadId: "111", sender: "222", senderName: "A", text: "-ping", timestamp: 3000, isE2EE: true }
	];
	const client = makeFakePollClient([{ messages: old }, { messages: fresh }, { messages: [] }]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		assert.strictEqual(poller.isDrained(), true);
		assert.strictEqual(dispatched.length, 0, "drain dispatches nothing");
		assert.strictEqual(poller.getCursor(), "m2", "cursor moves past the drained messages");
		assert.strictEqual(client.calls[0].since, null, "first poll has no cursor");

		const round = await poller.pollOnce();
		await flush();
		assert.strictEqual(round.dispatched, 1);
		assert.strictEqual(dispatched.length, 1);
		assert.deepStrictEqual(dispatched[0], {
			type: "message",
			messageID: "m3",
			threadID: "111",
			senderID: "222",
			body: "-ping",
			timestamp: 3000,
			isGroup: false,
			isE2EE: true,
			participantIDs: ["222", "999"],
			attachments: []
		});
		assert.strictEqual(client.calls[1].since, "m2", "second poll resumes from the cursor");
		assert.strictEqual(poller.getCursor(), "m3");
	} finally {
		poller.stop();
	}
});

test("poller drain loops past a backlog larger than one page (>50 messages)", async () => {
	// 120 old messages already in the store: the drain must consume all three
	// pages (50 + 50 + 20) and dispatch nothing, so none of them is later
	// treated as "new". A single-page drain would leak messages 51–120.
	const store = Array.from({ length: 120 }, (_, i) => ({
		id: `m${i + 1}`, threadId: "111", sender: "222", senderName: "A",
		text: `old ${i + 1}`, timestamp: 1000 + i, isE2EE: true
	}));
	const client = {
		calls: [],
		messages: async (since, limit) => {
			client.calls.push({ since, limit });
			const start = since ? store.findIndex(m => m.id === since) + 1 : 0;
			return { ok: true, messages: store.slice(start, start + limit) };
		}
	};
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		assert.strictEqual(poller.isDrained(), true);
		assert.strictEqual(dispatched.length, 0, "drain dispatches nothing");
		assert.strictEqual(poller.getCursor(), "m120", "cursor moves past the whole backlog");
		assert.strictEqual(client.calls.length, 3, "drain polls 3 pages (50 + 50 + 20)");

		// A genuinely new message after the drain still dispatches.
		store.push({ id: "m121", threadId: "111", sender: "222", senderName: "A", text: "-ping", timestamp: 9999, isE2EE: true });
		const round = await poller.pollOnce();
		await flush();
		assert.strictEqual(round.dispatched, 1);
		assert.strictEqual(dispatched.length, 1);
		assert.strictEqual(dispatched[0].messageID, "m121");
	} finally {
		poller.stop();
	}
});

test("poller skips own messages, empty text, null threadId, unknown sender", async () => {
	const client = makeFakePollClient([
		{ messages: [] }, // drain: nothing
		{
			messages: [
				{ id: "o1", threadId: "111", sender: "999", text: "my own message", timestamp: 1, isE2EE: true },
				{ id: "e1", threadId: "111", sender: "222", text: "", timestamp: 2, isE2EE: true },
				{ id: "n1", threadId: null, sender: "222", text: "-ping", timestamp: 3, isE2EE: true },
				{ id: "u1", threadId: "111", sender: null, text: "-ping", timestamp: 4, isE2EE: true },
				{ id: "g1", threadId: "111", sender: "222", text: "-ping", timestamp: 5, isE2EE: true }
			]
		}
	]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		const round = await poller.pollOnce();
		await flush();
		assert.strictEqual(round.dispatched, 1, "only the genuine message dispatches");
		assert.strictEqual(dispatched.length, 1);
		assert.strictEqual(dispatched[0].messageID, "g1");
		assert.strictEqual(poller.getCursor(), "g1", "cursor still advances past skipped messages");
	} finally {
		poller.stop();
	}
});

test("poller marks the dispatched thread E2EE, passes attachments, and logs the dispatch", async () => {
	const client = makeFakePollClient([
		{ messages: [] }, // drain: nothing
		{
			messages: [
				{
					id: "m1", threadId: "111", sender: "222", senderName: "A",
					text: "-ping", timestamp: 1, isE2EE: true,
					attachments: [{ type: "photo", url: "https://scontent.fbcdn.net/v/pic.jpg" }]
				}
			]
		}
	]);
	const api = makeBotApi();
	const dispatched = [];
	const logBefore = capturedLogs.length;
	const poller = startPoller({
		client,
		api,
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		assert.strictEqual(getCachedE2EE(api.ctx, "111"), null, "thread is not marked before dispatch");
		const round = await poller.pollOnce();
		await flush();
		assert.strictEqual(round.dispatched, 1);
		assert.strictEqual(dispatched.length, 1);
		assert.deepStrictEqual(dispatched[0].attachments, [{ type: "photo", url: "https://scontent.fbcdn.net/v/pic.jpg" }]);
		// The dispatch marks the thread E2EE, so replies route straight
		// through the bridge (sendMessage direct route) instead of
		// depending on the normal send failing with E2EE-flavored text.
		assert.strictEqual(getCachedE2EE(api.ctx, "111"), true, "dispatch marks the thread E2EE");
		const newLogs = capturedLogs.slice(logBefore);
		assert.ok(
			newLogs.some((entry) => entry[0] === "info" && String(entry[2] || "").includes("dispatch m1")),
			"dispatch is logged: " + JSON.stringify(newLogs)
		);
	} finally {
		poller.stop();
	}
});

test("poller dispatches a picture-only message (empty text, has attachments)", async () => {
	const client = makeFakePollClient([
		{ messages: [] }, // drain: nothing
		{
			messages: [
				{
					id: "p1", threadId: "111", sender: "222", senderName: "A",
					text: "", timestamp: 1, isE2EE: true,
					attachments: [{ type: "photo", url: "https://scontent.fbcdn.net/v/pic.jpg" }]
				}
			]
		}
	]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		const round = await poller.pollOnce();
		await flush();
		assert.strictEqual(round.dispatched, 1, "picture-only message dispatches");
		assert.strictEqual(dispatched.length, 1);
		assert.strictEqual(dispatched[0].messageID, "p1");
		assert.strictEqual(dispatched[0].body, "");
		assert.deepStrictEqual(dispatched[0].attachments, [{ type: "photo", url: "https://scontent.fbcdn.net/v/pic.jpg" }]);
	} finally {
		poller.stop();
	}
});

test("poller dedups re-delivered ids (cursor lost across a bridge restart)", async () => {
	const client = makeFakePollClient([
		{ messages: [] },
		{ messages: [{ id: "d1", threadId: "111", sender: "222", text: "-ping", timestamp: 1, isE2EE: true }] },
		// Bridge restarted: the same message comes back from the start.
		{ messages: [
			{ id: "d1", threadId: "111", sender: "222", text: "-ping", timestamp: 1, isE2EE: true },
			{ id: "d2", threadId: "111", sender: "222", text: "-pong", timestamp: 2, isE2EE: true }
		] }
	]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		await poller.pollOnce();
		await flush();
		assert.strictEqual(dispatched.length, 1);
		await poller.pollOnce();
		await flush();
		assert.strictEqual(dispatched.length, 2, "d1 not re-dispatched, d2 is new");
		assert.deepStrictEqual(dispatched.map((e) => e.messageID), ["d1", "d2"]);
	} finally {
		poller.stop();
	}
});

test("poller survives bridge-down rounds without throwing, then recovers", async () => {
	const client = makeFakePollClient([
		{ messages: [] },
		bridgeError("BRIDGE_UNREACHABLE", "could not reach the bridge"),
		bridgeError("BRIDGE_NOT_READY", "bridge is starting"),
		{ messages: [{ id: "r1", threadId: "111", sender: "222", text: "-ping", timestamp: 1, isE2EE: true }] }
	]);
	const dispatched = [];
	capturedLogs.length = 0;
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000,
		downBackoffMs: 30000
	});
	try {
		await poller.drainPromise;
		const down1 = await poller.pollOnce();
		assert.strictEqual(down1.ok, false, "down round reports failure, does not throw");
		const down2 = await poller.pollOnce();
		assert.strictEqual(down2.ok, false);
		assert.strictEqual(dispatched.length, 0);
		assert.ok(capturedLogs.filter(([l]) => l === "warn").length >= 2, "one warn per down round");

		const up = await poller.pollOnce();
		await flush();
		assert.strictEqual(up.ok, true);
		assert.strictEqual(dispatched.length, 1, "poller recovers when the bridge comes back");
		assert.strictEqual(dispatched[0].messageID, "r1");
	} finally {
		poller.stop();
	}
});

test("poller drain failure defers the drain — the next round drains, never dispatches old messages", async () => {
	const client = makeFakePollClient([
		bridgeError("BRIDGE_UNREACHABLE", "bridge down at boot"),
		{ messages: [{ id: "x1", threadId: "111", sender: "222", text: "old", timestamp: 1, isE2EE: true }] },
		{ messages: [{ id: "x2", threadId: "111", sender: "222", text: "-ping", timestamp: 2, isE2EE: true }] }
	]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => { dispatched.push(event); },
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		assert.strictEqual(poller.isDrained(), false, "failed drain does not count as drained");
		const round1 = await poller.pollOnce();
		assert.strictEqual(round1.drained, true, "first successful poll is the drain");
		assert.strictEqual(dispatched.length, 0, "old message x1 never dispatched");
		await poller.pollOnce();
		await flush();
		assert.strictEqual(dispatched.length, 1);
		assert.strictEqual(dispatched[0].messageID, "x2");
	} finally {
		poller.stop();
	}
});

test("a handlerAction throw never stalls the poller", async () => {
	const client = makeFakePollClient([
		{ messages: [] },
		{ messages: [
			{ id: "b1", threadId: "111", sender: "222", text: "-boom", timestamp: 1, isE2EE: true },
			{ id: "b2", threadId: "111", sender: "222", text: "-ping", timestamp: 2, isE2EE: true }
		] },
		{ messages: [{ id: "b3", threadId: "111", sender: "222", text: "-pong", timestamp: 3, isE2EE: true }] }
	]);
	const dispatched = [];
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async (event) => {
			dispatched.push(event.messageID);
			if (event.messageID === "b1")
				throw new Error("handler exploded");
		},
		pollIntervalMs: 60000
	});
	try {
		await poller.drainPromise;
		const round = await poller.pollOnce();
		assert.strictEqual(round.dispatched, 2, "both messages dispatched despite the throw");
		await flush();
		const round2 = await poller.pollOnce();
		await flush();
		assert.strictEqual(round2.dispatched, 1, "poller keeps polling after a handler throw");
		assert.deepStrictEqual(dispatched, ["b1", "b2", "b3"]);
	} finally {
		poller.stop();
	}
});

test("poller stop() is idempotent and stops further rounds", async () => {
	const client = makeFakePollClient([{ messages: [] }]);
	const poller = startPoller({
		client,
		api: makeBotApi(),
		handlerAction: async () => {},
		pollIntervalMs: 60000
	});
	await poller.drainPromise;
	poller.stop();
	poller.stop();
	assert.strictEqual(poller.isStopped(), true);
	const after = await poller.pollOnce();
	assert.strictEqual(after.skipped, true, "no rounds after stop()");
	assert.strictEqual(client.calls.length, 1, "only the drain poll ran");
});

// ---------------------------------------------------------------------------
// (f) setup
// ---------------------------------------------------------------------------

test("setup: disabled config returns null and attaches nothing", () => {
	const api = makeBotApi();
	const out = bridgeSetup({
		api,
		config: { e2eeBridge: { enabled: false, baseUrl: "http://127.0.0.1:8083", apiKey: "fake-key-for-test" } }
	});
	assert.strictEqual(out, null);
	assert.strictEqual(api.ctx.e2eeBridge, undefined, "no client attached when disabled");
});

test("setup: missing e2eeBridge section returns null", () => {
	const api = makeBotApi();
	assert.strictEqual(bridgeSetup({ api, config: {} }), null);
	assert.strictEqual(api.ctx.e2eeBridge, undefined);
});

test("setup: enabled but missing key returns null and attaches nothing", () => {
	const api = makeBotApi();
	delete process.env.E2EE_BRIDGE_API_KEY;
	const out = bridgeSetup({
		api,
		config: { e2eeBridge: { enabled: true, baseUrl: "http://127.0.0.1:8083", apiKey: "${E2EE_BRIDGE_API_KEY}" } }
	});
	assert.strictEqual(out, null, "no key in env → disabled");
	assert.strictEqual(api.ctx.e2eeBridge, undefined);
});

test("setup: enabled with a key expands ${E2EE_BRIDGE_API_KEY} and attaches the client", () => {
	const api = makeBotApi();
	const created = [];
	process.env.E2EE_BRIDGE_API_KEY = "fake-key-for-test-only";
	try {
		const out = bridgeSetup({
			api,
			config: {
				e2eeBridge: {
					enabled: true,
					baseUrl: "http://127.0.0.1:8083",
					pollIntervalMs: 7000,
					apiKey: "${E2EE_BRIDGE_API_KEY}"
				}
			},
			createClient: (opts) => {
				created.push(opts);
				return { fake: true, ...opts };
			}
		});
		assert.ok(out, "setup returns a handle");
		assert.strictEqual(out.pollIntervalMs, 7000);
		assert.strictEqual(out.client, api.ctx.e2eeBridge, "client attached to api.ctx");
		assert.deepStrictEqual(created, [{ baseUrl: "http://127.0.0.1:8083", apiKey: "fake-key-for-test-only" }],
			"placeholder expanded from the environment, never the literal ${...}");
	} finally {
		delete process.env.E2EE_BRIDGE_API_KEY;
	}
});

test("setup: enabled with a real E2EEBridgeClient constructs (no network at build time)", () => {
	const api = makeBotApi();
	const out = bridgeSetup({
		api,
		config: {
			e2eeBridge: {
				enabled: true,
				apiKey: "fake-key-for-test-only"
			}
		}
	});
	assert.ok(out, "real client constructs without network");
	assert.strictEqual(typeof out.client.send, "function");
	assert.strictEqual(typeof out.client.messages, "function");
	assert.strictEqual(out.pollIntervalMs, 5000, "default poll interval");
	assert.strictEqual(out.client, api.ctx.e2eeBridge);
});

test("setup: a literal (non-placeholder) apiKey is used as-is", () => {
	const api = makeBotApi();
	const created = [];
	const out = bridgeSetup({
		api,
		config: { e2eeBridge: { enabled: true, apiKey: "fake-literal-key" } },
		createClient: (opts) => {
			created.push(opts);
			return { fake: true };
		}
	});
	assert.ok(out);
	assert.strictEqual(created[0].apiKey, "fake-literal-key");
});
