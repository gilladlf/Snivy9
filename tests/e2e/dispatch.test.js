"use strict";
// tests/e2e/dispatch.test.js
//
// End-to-end dispatch with a MOCKED ariyan transport (no network, no FB
// account): a NewMessage MQTT delta goes through the REAL parseDelta ->
// handlerAction -> handlerEvents -> command onStart path, and replies
// come back through the REAL utils.message factory into a recording mock
// api.
//
// Covers the E2EE_VERDICT.md §5 suggested harness cases:
// - group message -> unchanged behavior (regression guard)
// - non-E2EE 1:1 message -> full command dispatch (regression guard)
// - E2EE 1:1 empty-body delta -> dropped, exactly one log line, no crash,
//   no reply attempt (and still one line on a repeat)
// - E2EE 1:1 ciphertext-shaped body -> dropped, no dispatch
// - plaintext send into a flagged E2EE thread -> E2EE_THREAD error
//   (tested against the real sendMessage module in
//   tests/unit/e2ee-fallback.test.js; utils.message swallows send errors,
//   so it cannot be observed through dispatch)
// Plus: role gates, countDown + cooldowns behavior, and the mj /
// pinterest commands driven through full dispatch with mocked APIs.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers, axiosStub } = require("../helpers/stub-deps");
installStubs();
const {
	setupGlobals, resetState, seedThreadAndUser, makeDataStores,
	makeMockApi, logCapture, ROOT
} = require("../helpers/globals");
setupGlobals({ useRealUtils: true });

const { parseDelta } = withUnrefedTimers(() =>
	require(path.join(ROOT, "Ariyan", "src", "apis", "mqttDeltaValue.js")));
const handlerActionFactory = withUnrefedTimers(() =>
	require(path.join(ROOT, "bot", "handler", "handlerAction.js")));
const SimpleCache = withUnrefedTimers(() =>
	require(path.join(ROOT, "Ariyan", "src", "utils", "cache.js")));
const mj = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "mj.js")));
const pin = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "pinterest.js")));
const cooldownManager = withUnrefedTimers(() =>
	require(path.join(ROOT, "func", "cooldownManager.js")));

let threadSeq = 0;
function nextThreadId() {
	threadSeq++;
	return `100000000000${String(threadSeq).padStart(3, "0")}`;
}
function nextUserId() {
	threadSeq++;
	return `200000000000${String(threadSeq).padStart(3, "0")}`;
}

function makeCtx() {
	return {
		userID: "999",
		clientID: "test-client",
		jar: {},
		cache: new SimpleCache(),
		globalOptions: {},
		validator: { isValidMessage: () => true, validateIDArray: () => true, isValidThreadID: () => true }
	};
}
const defaultFuncs = {
	post: async () => { throw new Error("no network in tests"); },
	postFormData: async () => { throw new Error("no network in tests"); },
	get: async () => { throw new Error("no network in tests"); }
};

function groupDelta(body, threadFbId, senderID) {
	return { delta: { class: "NewMessage", threadKey: { threadFbId }, messageMetadata: { actorFbId: senderID, messageId: "mid." + Date.now() + Math.random(), timestamp: Date.now(), offlineThreadingId: String(Date.now()), threadKey: { threadFbId } }, body, attachments: [], participants: [senderID] } };
}
function dmDelta(body, otherUserFbId, senderID) {
	return { delta: { class: "NewMessage", threadKey: { otherUserFbId }, messageMetadata: { actorFbId: senderID, messageId: "mid." + Date.now() + Math.random(), timestamp: Date.now(), offlineThreadingId: String(Date.now()), threadKey: { otherUserFbId } }, body, attachments: [], participants: [senderID] } };
}

function parseEvent(delta, api, ctx) {
	return new Promise((resolve, reject) => {
		const to = setTimeout(() => reject(new Error("parseDelta timed out")), 5000);
		parseDelta(defaultFuncs, api, ctx, (err, event) => {
			clearTimeout(to);
			if (err) reject(err);
			else resolve(event);
		}, delta);
	});
}

async function waitFor(cond, { timeoutMs = 5000, label = "condition" } = {}) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (cond()) return;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error(`timed out waiting for: ${label}`);
}

// Per-test fixtures.
let api;
let handlerAction;
let ctx;
const calls = { ping: 0, admin: 0, cd60: 0, cds60: 0 };
let realGetStreamFromURL;

beforeEach(() => {
	resetState();
	calls.ping = 0;
	calls.admin = 0;
	calls.cd60 = 0;
	calls.cds60 = 0;
	ctx = makeCtx();
	api = makeMockApi();
	const stores = makeDataStores();
	// handlerAction requires handlerEvents LAZILY at factory-call time
	// (not at require time), so the call itself must be wrapped: the
	// first call creates the SpamTracker / CooldownManager /
	// AnalyticsBatcher intervals, which must be unref'd or `node --test`
	// hangs after the tests pass.
	handlerAction = withUnrefedTimers(() => handlerActionFactory(
		api, null, null, null, null,
		stores.usersData, stores.threadsData, stores.dashBoardData, stores.globalData));

	global.GoatBot.commands.set("pingtest", {
		config: { name: "pingtest", role: 0, countDown: 0, category: "test" },
		onStart: async ({ message }) => { calls.ping++; await message.reply("pong"); }
	});
	global.GoatBot.commands.set("admincmd", {
		config: { name: "admincmd", role: 2, countDown: 0, category: "test" },
		onStart: async ({ message }) => { calls.admin++; await message.reply("admin-ok"); }
	});
	global.GoatBot.commands.set("cd60", {
		config: { name: "cd60", role: 0, countDown: 60, category: "test" },
		onStart: async ({ message }) => { calls.cd60++; await message.reply("cd-ok"); }
	});
	global.GoatBot.commands.set("cds60", {
		config: { name: "cds60", role: 0, cooldowns: 60, category: "test" },
		onStart: async ({ message }) => { calls.cds60++; await message.reply("cds-ok"); }
	});
	axiosStub.get = async () => { throw new Error("axios.get not stubbed for this call"); };
	axiosStub.post = async () => { throw new Error("axios.post not stubbed for this call"); };
	realGetStreamFromURL = global.utils.getStreamFromURL;
});

afterEach(() => {
	global.utils.getStreamFromURL = realGetStreamFromURL;
});

function sentBodies() {
	return api.sent.map((s) => (typeof s.form === "string" ? s.form : s.form.body));
}

test("group message dispatches the command and the reply is sent", async () => {
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	const event = await parseEvent(groupDelta("-pingtest", tid, sid), api, ctx);
	assert.strictEqual(event.type, "message");
	assert.strictEqual(event.isGroup, true);
	await handlerAction(event);
	await waitFor(() => api.sent.length >= 1, { label: "pong reply" });
	assert.strictEqual(calls.ping, 1);
	assert.deepStrictEqual(sentBodies(), ["pong"]);
	assert.strictEqual(api.sent[0].threadID, tid);
	assert.strictEqual(api.sent[0].replyToMessage, event.messageID, "reply quotes the command message");
});

test("non-E2EE 1:1 message dispatches the command (regression guard)", async () => {
	const uid = nextUserId();
	seedThreadAndUser(uid, uid, { isGroup: false });
	const event = await parseEvent(dmDelta("-pingtest", uid, uid), api, ctx);
	assert.strictEqual(event.isGroup, false);
	await handlerAction(event);
	await waitFor(() => api.sent.length >= 1, { label: "pong reply in 1:1" });
	assert.strictEqual(calls.ping, 1);
	assert.deepStrictEqual(sentBodies(), ["pong"]);
});

test("E2EE 1:1 empty-body delta: dropped, exactly one log line, no reply, no crash", async () => {
	const uid = nextUserId();
	seedThreadAndUser(uid, uid, { isGroup: false });
	const event = await parseEvent(dmDelta("", uid, uid), api, ctx);
	assert.strictEqual(event.body, "");
	assert.strictEqual(event.isGroup, false);
	await handlerAction(event);
	await new Promise((r) => setTimeout(r, 300)); // let any async dispatch settle
	const e2eeLines = logCapture.lines.filter((l) => l.message.includes("[e2ee_message_unreadable]"));
	assert.strictEqual(e2eeLines.length, 1, `expected exactly one E2EE log line, got ${e2eeLines.length}`);
	assert.strictEqual(api.sent.length, 0, "no reply attempt into the E2EE thread");
	assert.strictEqual(calls.ping, 0, "no command dispatched");
	// A repeat message in the same thread logs nothing more (log-once/hour).
	const event2 = await parseEvent(dmDelta("", uid, uid), api, ctx);
	await handlerAction(event2);
	await new Promise((r) => setTimeout(r, 300));
	const e2eeLines2 = logCapture.lines.filter((l) => l.message.includes("[e2ee_message_unreadable]"));
	assert.strictEqual(e2eeLines2.length, 1, "repeat must not log again within the hour");
	assert.strictEqual(api.sent.length, 0);
});

test("E2EE 1:1 ciphertext-shaped body: dropped, no dispatch", async () => {
	const uid = nextUserId();
	seedThreadAndUser(uid, uid, { isGroup: false });
	// Ciphertext-shaped: long base64-ish blob, no prefix, no command.
	const blob = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4/QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl9gYWJjZA==";
	const event = await parseEvent(dmDelta(blob, uid, uid), api, ctx);
	assert.strictEqual(event.body, blob);
	await handlerAction(event);
	await new Promise((r) => setTimeout(r, 300));
	assert.strictEqual(calls.ping, 0, "ciphertext body must not dispatch any command");
	assert.strictEqual(api.sent.length, 0, "no reply to a ciphertext-shaped body");
});

test("role gate: role-2 command refused for role 0, allowed for bot admin", async () => {
	// Role 0 user.
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	const event = await parseEvent(groupDelta("-admincmd", tid, sid), api, ctx);
	await handlerAction(event);
	await waitFor(() => api.sent.length >= 1, { label: "permission reply" });
	assert.strictEqual(calls.admin, 0, "role-0 user must not run a role-2 command");
	assert.match(sentBodies()[0], /admin/i, "permission denial mentions admin");

	// Bot admin (role 2) in a fresh thread.
	const tid2 = nextThreadId();
	const adminId = nextUserId();
	global.GoatBot.config.adminBot = [adminId];
	seedThreadAndUser(tid2, adminId, { isGroup: true });
	const event2 = await parseEvent(groupDelta("-admincmd", tid2, adminId), api, ctx);
	await handlerAction(event2);
	await waitFor(() => calls.admin === 1, { label: "admin command run" });
	assert.deepStrictEqual(sentBodies().slice(1), ["admin-ok"]);
});

test("countDown cooldown: second call inside the window is throttled", async () => {
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-cd60", tid, sid), api, ctx));
	await waitFor(() => calls.cd60 === 1, { label: "first cd60 run" });
	// The handler records the cooldown only AFTER onStart returns; wait
	// for it explicitly so the second dispatch is deterministically inside
	// the window (no sleep-based guessing).
	await waitFor(() => cooldownManager.checkCooldown("cd60", sid, 60000).onCooldown,
		{ label: "cd60 cooldown recorded" });
	await handlerAction(await parseEvent(groupDelta("-cd60", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 2, { label: "cooldown reply" });
	assert.strictEqual(calls.cd60, 1, "second call must not run onStart again");
	assert.match(sentBodies()[1], /wait \d+s before using this command again/,
		`second reply is the cooldown notice, got: ${sentBodies()[1]}`);
});

test("cooldowns (not countDown) is honoured too", async () => {
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-cds60", tid, sid), api, ctx));
	await waitFor(() => calls.cds60 === 1, { label: "first cds60 run" });
	await waitFor(() => cooldownManager.checkCooldown("cds60", sid, 60000).onCooldown,
		{ label: "cds60 cooldown recorded" });
	await handlerAction(await parseEvent(groupDelta("-cds60", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 2, { label: "cooldown reply" });
	assert.strictEqual(calls.cds60, 1, "a `cooldowns`-only command must also be throttled");
	assert.match(sentBodies()[1], /wait \d+s before using this command again/);
});

test("unknown command gets the 'Unknown command' reply", async () => {
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-nosuchcmd123", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 1, { label: "unknown-command reply" });
	assert.match(sentBodies()[0], /Unknown command "nosuchcmd123"/);
});

test("handlerCheckData: known thread + new user still creates the user (old early-return bug)", async () => {
	// Regression guard for the old handlerCheckData structure: a known
	// thread made the whole function return early, so the user branch
	// never ran for that event. The branches now run concurrently.
	const tid = nextThreadId();
	const sid = nextUserId();
	// Seed ONLY the thread — the user is brand new.
	global.db.allThreadData.push({
		threadID: tid, threadName: "Test Group", adminIDs: [],
		banned: { status: false }, data: {}, settings: {}
	});
	global.db.receivedTheFirstMessage[tid] = true;
	assert.strictEqual(global.db.allUserData.length, 0, "no users seeded");
	await handlerAction(await parseEvent(groupDelta("-pingtest", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 1, { label: "pong reply" });
	assert.strictEqual(calls.ping, 1);
	const created = global.db.allUserData.find((u) => String(u.userID) === sid);
	assert.ok(created, "the new user must have been created despite the known thread");
});

test("handlerCheckData: brand-new thread + user are both created, then the command runs", async () => {
	const tid = nextThreadId();
	const sid = nextUserId();
	assert.strictEqual(global.db.allThreadData.length, 0);
	assert.strictEqual(global.db.allUserData.length, 0);
	await handlerAction(await parseEvent(groupDelta("-pingtest", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 1, { label: "pong reply" });
	assert.strictEqual(calls.ping, 1);
	assert.ok(global.db.allThreadData.some((t) => String(t.threadID) === tid), "thread created");
	assert.ok(global.db.allUserData.some((u) => String(u.userID) === sid), "user created");
	assert.strictEqual(global.db.receivedTheFirstMessage[tid], true, "first-message marker set");
});

test("mj through full dispatch with mocked TrueAI API", async () => {
	const streamCalls = [];
	global.utils.getStreamFromURL = async (url) => {
		streamCalls.push(url);
		return { path: "fake-stream.jpg", url };
	};
	global.GoatBot.config.midjourney = { apiUrl: "http://mock-mj.test", fallbackApiUrl: null, apiKey: "k-test" };
	global.GoatBot.commands.set("mj", mj);
	const TASK = { id: "t1", status: "completed", imageUrl: "https://cdn.example.com/grid.webp", images: ["https://cdn.example.com/u1.jpg", "https://cdn.example.com/u2.jpg", "https://cdn.example.com/u3.jpg", "https://cdn.example.com/u4.jpg"] };
	axiosStub.post = async (url, body) => {
		assert.strictEqual(url, "http://mock-mj.test/v1/generate");
		assert.strictEqual(body.prompt, "a castle");
		return { data: { id: "t1", status: "processing" } };
	};
	axiosStub.get = async (url) => {
		assert.ok(url.startsWith("http://mock-mj.test/v1/tasks/t1/wait"));
		return { data: TASK };
	};
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-mj a castle", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 2, { label: "mj generating + grid replies" });
	assert.deepStrictEqual(sentBodies()[0], "generating Image...");
	const grid = api.sent[1].form;
	assert.ok(grid.body.includes("Midjourney Image Generated"));
	assert.ok(grid.body.includes("U1 | U2 | U3 | U4"), "grid caption carries the U-pick line");
	assert.ok(grid.body.includes("U1-U4"));
	assert.ok(grid.attachment, "grid sent with attachment");
	assert.ok(streamCalls.includes("https://cdn.example.com/grid.webp"));
	// U1 pick: reply to the grid message through the handler's onReply path.
	const gridID = api.sent[1].messageID;
	const entry = global.GoatBot.onReply.get(gridID);
	assert.ok(entry, "mj onReply armed on the grid message");
	const replyDelta = groupDelta("U1", tid, sid);
	const replyEvent = await parseEvent(replyDelta, api, ctx);
	replyEvent.type = "message_reply";
	replyEvent.messageReply = { messageID: gridID };
	await handlerAction(replyEvent);
	await waitFor(() => api.sent.length >= 3, { label: "U1 single reply" });
	assert.strictEqual(api.sent[2].form.body, "U1");
	assert.ok(api.sent[2].form.attachment);
});

test("pinterest through full dispatch with mocked fetch", async () => {
	const streamCalls = [];
	global.utils.getStreamFromURL = async (url) => {
		streamCalls.push(url);
		return { path: "fake-stream.jpg", url };
	};
	global.GoatBot.commands.set("pinterest", pin);
	const { parsePinResults } = pin._internal;
	let html = "";
	const seg = (n) => n.toString(16).padStart(2, "0");
	for (let i = 0; i < 6; i++) {
		const h = `${seg(i)}/${seg(i + 1)}/${seg(i + 2)}/${(i + 1).toString(16).padStart(16, "0")}`;
		html += ` https://i.pinimg.com/236x/${h}.jpg https://i.pinimg.com/474x/${h}.jpg https://i.pinimg.com/736x/${h}.jpg`;
	}
	assert.strictEqual(parsePinResults(html).length, 6, "fixture has 6 pins");
	// A tiny valid JPEG (200x300 red, 640 bytes) for the thumbnail
	// downloads (collage input). Embedded base64 — sharp is stubbed
	// in tests, so it cannot be generated here.
	const thumbJpeg = Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAEsAMgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUI/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmwCO0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//2Q==", "base64");
	// Inject the REAL sharp (loaded by absolute path, bypassing the
	// module-name stub) so the collage actually builds in this test.
	pin._internal._setSharp(require(path.join(ROOT, "node_modules", "sharp", "dist", "index.cjs")));
	axiosStub.get = async (url) => {
		if (url.startsWith("https://i.pinimg.com/")) {
			return { data: thumbJpeg, headers: { "content-type": "image/jpeg" } };
		}
		assert.ok(url.startsWith("https://www.pinterest.com/search/pins/?q=cute%20cats&rs=typed"));
		return { data: html };
	};
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-pinterest cute cats", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 2, { label: "pinterest processing + page replies" });
	const page = api.sent[1].form;
	assert.ok(page.attachment && page.attachment.path === "pinterest_collage.jpg", "page sends the collage");
	assert.ok(page.body.includes("page 1/1"));
	assert.strictEqual(api.unsent.length, 1, "processing message unsent");
	assert.strictEqual(api.unsent[0], api.sent[0].messageID);
	// Pick #3 via reply to the page message.
	const pageID = api.sent[1].messageID;
	const entry = global.GoatBot.onReply.get(pageID);
	assert.ok(entry, "pinterest onReply armed on the page message");
	const replyEvent = await parseEvent(groupDelta("3", tid, sid), api, ctx);
	replyEvent.type = "message_reply";
	replyEvent.messageReply = { messageID: pageID };
	await handlerAction(replyEvent);
	await waitFor(() => api.sent.length >= 3, { label: "pick-3 full image reply" });
	assert.ok(api.sent[2].form.attachment, "pick sends the full image");
	assert.ok(streamCalls[streamCalls.length - 1].includes("/736x/"), "pick streamed the 736x full URL");
});

test("bare-prefix reply carries a random Messenger effect (owner + non-owner)", async () => {
	const EFFECTS = ["love", "gift", "fire", "confetti", "sparkles"];
	// Non-owner: the plain onlyPrefix branch attaches { body, effect }.
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 1, { label: "bare-prefix reply" });
	const form = api.sent[0].form;
	assert.ok(typeof form === "object" && typeof form.body === "string", "reply is a form object with a body");
	assert.ok(EFFECTS.includes(form.effect), `reply must carry a canonical effect, got ${form.effect}`);

	// Owner (master): the sendOwnerReply branch attaches the effect too,
	// alongside the mention.
	const tid2 = nextThreadId();
	const ownerId = nextUserId();
	global.GoatBot.config.master = [ownerId];
	seedThreadAndUser(tid2, ownerId, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("-", tid2, ownerId), api, ctx));
	await waitFor(() => api.sent.length >= 2, { label: "owner bare-prefix reply" });
	const ownerForm = api.sent[1].form;
	assert.ok(EFFECTS.includes(ownerForm.effect), `owner reply must carry a canonical effect, got ${ownerForm.effect}`);
	assert.ok(Array.isArray(ownerForm.mentions) && ownerForm.mentions.length === 1, "owner reply still mentions the owner");
});

test("prefix-less admin dispatch: args correct, removeCommandNameFromBody strips the name", async () => {
	const seen = { runs: 0, args: null, stripped: null, stripped3: null };
	global.GoatBot.commands.set("argtest", {
		config: { name: "argtest", role: 0, countDown: 0, category: "test" },
		onStart: async ({ args, message, removeCommandNameFromBody }) => {
			seen.runs++;
			seen.args = [...args];
			seen.stripped = removeCommandNameFromBody();
			seen.stripped3 = removeCommandNameFromBody("argtest hello world", "-", "argtest");
			await message.reply("argtest-ok");
		}
	});
	global.GoatBot.config.noPrefix = true;
	const tid = nextThreadId();
	const ownerId = nextUserId();
	global.GoatBot.config.master = [ownerId];
	seedThreadAndUser(tid, ownerId, { isGroup: true });

	// Prefix-less: "argtest hello world" (no dash).
	await handlerAction(await parseEvent(groupDelta("argtest hello world", tid, ownerId), api, ctx));
	await waitFor(() => seen.runs === 1, { label: "prefix-less argtest run" });
	assert.deepStrictEqual(seen.args, ["hello", "world"], "args must not contain the command name");
	assert.strictEqual(seen.stripped, "hello world", "no-arg strip must not contain the command name");
	assert.strictEqual(seen.stripped3, "hello world", "3-arg strip must not contain the command name");
	assert.deepStrictEqual(sentBodies(), ["argtest-ok"]);

	// Prefixed: "-argtest hello world" behaves identically. The cooldown
	// manager floors a countDown of 0 to its 1s default, so wait past
	// it before the second dispatch of the same command by the same user.
	await new Promise((r) => setTimeout(r, 1100));
	await handlerAction(await parseEvent(groupDelta("-argtest hello world", tid, ownerId), api, ctx));
	await waitFor(() => seen.runs === 2, { label: "prefixed argtest run" });
	assert.deepStrictEqual(seen.args, ["hello", "world"]);
	assert.strictEqual(seen.stripped, "hello world");
});

test("prefix-less dispatch stays admin-only: a normal user without prefix gets nothing", async () => {
	const seen = { runs: 0 };
	global.GoatBot.commands.set("argtest2", {
		config: { name: "argtest2", role: 0, countDown: 0, category: "test" },
		onStart: async ({ message }) => { seen.runs++; await message.reply("argtest2-ok"); }
	});
	global.GoatBot.config.noPrefix = true;
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	await handlerAction(await parseEvent(groupDelta("argtest2 hello", tid, sid), api, ctx));
	await new Promise((r) => setTimeout(r, 300)); // let any async dispatch settle
	assert.strictEqual(seen.runs, 0, "role-0 user must not dispatch without a prefix");
	assert.strictEqual(api.sent.length, 0, "no reply to a prefix-less non-admin message");
	// The same user WITH the prefix still works.
	await handlerAction(await parseEvent(groupDelta("-argtest2 hello", tid, sid), api, ctx));
	await waitFor(() => seen.runs === 1, { label: "prefixed argtest2 run" });
	assert.deepStrictEqual(sentBodies(), ["argtest2-ok"]);
});

test("human reply delay: enabled with tiny bounds, the command still dispatches", async () => {
	global.GoatBot.config.replyDelay = { enabled: true, minMs: 10, maxMs: 20 };
	const tid = nextThreadId();
	const sid = nextUserId();
	seedThreadAndUser(tid, sid, { isGroup: true });
	const started = Date.now();
	await handlerAction(await parseEvent(groupDelta("-pingtest", tid, sid), api, ctx));
	await waitFor(() => api.sent.length >= 1, { label: "pong reply after delay" });
	const elapsed = Date.now() - started;
	assert.strictEqual(calls.ping, 1, "command runs despite the delay");
	assert.deepStrictEqual(sentBodies(), ["pong"]);
	assert.ok(elapsed >= 10, `a delay should have happened, elapsed ${elapsed}ms`);
});
