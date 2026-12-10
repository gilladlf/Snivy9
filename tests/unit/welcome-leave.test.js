"use strict";
// tests/unit/welcome-leave.test.js
//
// Join/leave events with a MOCKED api (no network, no Facebook account):
// the REAL event modules from scripts/events/ are required and driven with
// crafted logMessageData, mirroring how bot/handler/handlerEvents.js
// (line ~1113) invokes them: onStart may return a function, which the
// handler then awaits.
//
// FINDING (see report): there is NO welcome-on-join sender in this tree.
// scripts/events/welcome.js does not exist; scripts/cmds/setwelcome.js
// only CONFIGURES data.welcomeMessage / settings.sendWelcomeMessage, and
// nothing ever reads them to send a welcome. languages/events/en.js still
// carries an orphaned `welcome:` lang block. So the join side is covered
// through the handlers that DO exist: autoUpdateInfoThread (member add),
// checkwarn (warned rejoin), and logsbot (bot added/kicked). The leave
// side is covered through the real leave.js event.

const { test, beforeEach } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs } = require("../helpers/stub-deps");
installStubs();
const {
	setupGlobals, resetState, makeMockApi, makeFakeMessage, ROOT
} = require("../helpers/globals");
setupGlobals(); // stub utils: getTime fixed, drive a no-op
// The stub-utils Proxy resolves unknown keys to an async no-op function,
// so `drive` alone would have no getFile. Give it the real shape before
// leave.js destructures it at require time.
global.utils.drive = { getFile: async (fileId) => ({ path: `stub-${fileId}` }) };

// Real event modules (leave.js / logsbot.js destructure global.utils at
// require time, so globals must be set up first).
const leaveEvent = require(path.join(ROOT, "scripts", "events", "leave.js"));
const checkwarnEvent = require(path.join(ROOT, "scripts", "events", "checkwarn.js"));
const autoUpdateEvent = require(path.join(ROOT, "scripts", "events", "autoUpdateInfoThread.js"));
const logsbotEvent = require(path.join(ROOT, "scripts", "events", "logsbot.js"));

const BOT_ID = "999";
const THREAD_ID = "100000000000001";
const LEAVER_ID = "200000000000001";
const JOINER_ID = "200000000000002";
const AUTHOR_ID = "200000000000003";

// getLang built from the module's own langs.en, with %1/%2/%3 substitution
// (the same shape handlerEvents' createGetText2 produces).
function makeGetLang(mod) {
	return (key, ...args) => {
		let s = (mod.langs && mod.langs.en && mod.langs.en[key]) ?? key;
		args.forEach((a, i) => { s = s.split(`%${i + 1}`).join(String(a)); });
		return s;
	};
}

// In-memory threadsData with the real method shapes used by the events.
function makeThreadsData() {
	const store = new Map();
	const refreshCalls = [];
	const setCalls = [];
	return {
		store,
		refreshCalls,
		setCalls,
		seed(threadID, overrides = {}) {
			const record = {
				threadID: String(threadID),
				threadName: "Test Group",
				members: [],
				adminIDs: [],
				settings: { sendLeaveMessage: true, sendWelcomeMessage: true },
				data: {},
				...overrides
			};
			store.set(String(threadID), record);
			return record;
		},
		threadsData: {
			get: async (id) => store.get(String(id)),
			set: async (id, value, key) => {
				setCalls.push({ threadID: String(id), value, key });
				const record = store.get(String(id));
				if (!record) return;
				if (key) record[key] = value;
				else Object.assign(record, value);
			},
			refreshInfo: async (id, info) => { refreshCalls.push({ threadID: String(id), info }); }
		}
	};
}

const usersData = {
	getName: async (id) => `User ${id}`
};

function makeApi({ threadInfo = null } = {}) {
	const api = makeMockApi({ threadInfo });
	api.getCurrentUserID = () => BOT_ID;
	api.removed = [];
	api.removeUserFromGroup = (uid, threadID, callback) => {
		api.removed.push({ uid: String(uid), threadID: String(threadID) });
		if (typeof callback === "function") callback(null);
	};
	return api;
}

// message mock that also invokes the send callback (checkwarn passes one).
function makeMessage(api, event) {
	const base = makeFakeMessage(api, event);
	return {
		...base,
		send: async (form, callback) => {
			const result = await api.sendMessage(form, event.threadID);
			if (typeof callback === "function") callback();
			return result;
		}
	};
}

// Mirror handlerEvents: await onStart, then await the returned handler.
async function runEvent(mod, ctx) {
	const handler = await mod.onStart(ctx);
	if (typeof handler === "function") await handler();
	return handler;
}

function sentBodies(api) {
	return api.sent.map((s) => (typeof s.form === "string" ? s.form : s.form.body));
}

let threads;
let api;
let event;

beforeEach(() => {
	resetState();
	threads = makeThreadsData();
	threads.seed(THREAD_ID);
	api = makeApi();
	event = { threadID: THREAD_ID, author: AUTHOR_ID, senderID: AUTHOR_ID };
	global.GoatBot.config.adminBot = [];
});

// ---------------------------------------------------------------------------
// leave.js — log:unsubscribe
// ---------------------------------------------------------------------------

test("leave: self-leave sends '{userName} left the group'", async () => {
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	event.author = LEAVER_ID; // left on their own
	const handler = await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(typeof handler, "function", "leave returns a handler for log:unsubscribe");
	assert.strictEqual(api.sent.length, 1);
	assert.strictEqual(api.sent[0].threadID, THREAD_ID);
	assert.strictEqual(sentBodies(api)[0], `User ${LEAVER_ID} left the group`);
});

test("leave: kicked member sends '{userName} was kicked from the group'", async () => {
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	event.author = AUTHOR_ID; // someone else removed them
	await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(api.sent.length, 1);
	assert.strictEqual(sentBodies(api)[0], `User ${LEAVER_ID} was kicked from the group`);
});

test("leave: no message when sendLeaveMessage is off", async () => {
	threads.seed(THREAD_ID, { settings: { sendLeaveMessage: false } });
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(api.sent.length, 0);
});

test("leave: no message when the bot itself leaves", async () => {
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: BOT_ID };
	await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(api.sent.length, 0);
});

test("leave: no crash on missing logMessageData", async () => {
	event.logMessageType = "log:unsubscribe";
	delete event.logMessageData;
	await assert.doesNotReject(runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	}));
	assert.strictEqual(api.sent.length, 0, "nothing sent without a leaver id");
});

test("leave: non-unsubscribe event returns no handler, sends nothing", async () => {
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	const handler = await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(handler, undefined);
	assert.strictEqual(api.sent.length, 0);
});

test("leave: custom template substitutes placeholders and tags the user", async () => {
	threads.seed(THREAD_ID, {
		data: { leaveMessage: "{userNameTag} said bye to {threadName} at {time} ({session})" }
	});
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	event.author = LEAVER_ID;
	await runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	});
	assert.strictEqual(api.sent.length, 1);
	const form = api.sent[0].form;
	assert.strictEqual(form.body, `User ${LEAVER_ID} said bye to Test Group at 01/01/2026 00:00:00 (evening)`);
	assert.deepStrictEqual(form.mentions, [{ tag: `User ${LEAVER_ID}`, id: LEAVER_ID }]);
});

test("leave: leaveAttachment configured attaches files, message still sent", async () => {
	threads.seed(THREAD_ID, { data: { leaveAttachment: ["file-1"] } });
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	event.author = LEAVER_ID;
	await assert.doesNotReject(runEvent(leaveEvent, {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, usersData, getLang: makeGetLang(leaveEvent)
	}));
	assert.strictEqual(api.sent.length, 1);
	assert.strictEqual(sentBodies(api)[0], `User ${LEAVER_ID} left the group`);
	assert.deepStrictEqual(api.sent[0].form.attachment, [{ path: "stub-file-1" }]);
});

// ---------------------------------------------------------------------------
// checkwarn.js — log:subscribe (warned rejoin)
// ---------------------------------------------------------------------------

function checkwarnCtx() {
	return {
		threadsData: threads.threadsData, message: makeMessage(api, event),
		event, api, client: { getPrefix: () => "-" }, getLang: makeGetLang(checkwarnEvent)
	};
}

test("checkwarn: user warned 3 times rejoining gets warned and kicked", async () => {
	threads.seed(THREAD_ID, { data: { warn: [{ userID: JOINER_ID, list: 3 }] } });
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	await runEvent(checkwarnEvent, checkwarnCtx());
	assert.strictEqual(api.sent.length, 1);
	assert.match(sentBodies(api)[0], /has been warned 3 times before/);
	assert.match(sentBodies(api)[0], new RegExp(JOINER_ID));
	assert.deepStrictEqual(api.removed, [{ uid: JOINER_ID, threadID: THREAD_ID }]);
});

test("checkwarn: user warned fewer than 3 times is left alone", async () => {
	threads.seed(THREAD_ID, { data: { warn: [{ userID: JOINER_ID, list: 2 }] } });
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	await runEvent(checkwarnEvent, checkwarnCtx());
	assert.strictEqual(api.sent.length, 0);
	assert.strictEqual(api.removed.length, 0);
});

test("checkwarn: no warn list in thread data — no crash, nothing sent", async () => {
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	await assert.doesNotReject(runEvent(checkwarnEvent, checkwarnCtx()));
	assert.strictEqual(api.sent.length, 0);
});

test("checkwarn: missing logMessageData — no crash, nothing sent", async () => {
	threads.seed(THREAD_ID, { data: { warn: [{ userID: JOINER_ID, list: 3 }] } });
	event.logMessageType = "log:subscribe";
	delete event.logMessageData;
	await assert.doesNotReject(runEvent(checkwarnEvent, checkwarnCtx()));
	assert.strictEqual(api.sent.length, 0);
	assert.strictEqual(api.removed.length, 0);
});

test("checkwarn: non-subscribe event returns no handler", async () => {
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	const handler = await runEvent(checkwarnEvent, checkwarnCtx());
	assert.strictEqual(handler, undefined);
	assert.strictEqual(api.sent.length, 0);
});

// ---------------------------------------------------------------------------
// autoUpdateInfoThread.js — log:subscribe / log:unsubscribe member tracking
// ---------------------------------------------------------------------------

function autoUpdateCtx() {
	return { threadsData: threads.threadsData, event, api };
}

test("autoUpdate: new member on log:subscribe is added to members", async () => {
	api = makeApi({ threadInfo: {
		threadID: THREAD_ID, threadName: "Test Group", isGroup: true,
		userInfo: [{ id: JOINER_ID, gender: "FEMALE" }], nicknames: {}
	} });
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	await runEvent(autoUpdateEvent, autoUpdateCtx());
	assert.strictEqual(threads.refreshCalls.length, 1, "refreshInfo runs before the members update");
	const members = threads.store.get(THREAD_ID).members;
	assert.strictEqual(members.length, 1);
	assert.deepStrictEqual(members[0], {
		userID: JOINER_ID, name: "Joiner", gender: "FEMALE",
		nickname: null, inGroup: true, count: 0
	});
	assert.ok(threads.setCalls.some((c) => c.key === "members"), "members persisted via set()");
});

test("autoUpdate: returning member is updated in place, count preserved", async () => {
	api = makeApi({ threadInfo: {
		threadID: THREAD_ID, threadName: "Test Group", isGroup: true,
		userInfo: [{ id: JOINER_ID, gender: "FEMALE" }], nicknames: { [JOINER_ID]: "Jo" }
	} });
	threads.seed(THREAD_ID, { members: [
		{ userID: JOINER_ID, name: "Old Name", gender: "FEMALE", nickname: null, inGroup: false, count: 42 }
	] });
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	await runEvent(autoUpdateEvent, autoUpdateCtx());
	const members = threads.store.get(THREAD_ID).members;
	assert.strictEqual(members.length, 1, "no duplicate member row");
	assert.strictEqual(members[0].inGroup, true);
	assert.strictEqual(members[0].count, 42, "message count survives a rejoin");
	assert.strictEqual(members[0].nickname, "Jo");
});

test("autoUpdate: missing logMessageData — no crash, no handler", async () => {
	event.logMessageType = "log:subscribe";
	delete event.logMessageData;
	const handler = await runEvent(autoUpdateEvent, autoUpdateCtx());
	assert.strictEqual(handler, undefined);
	assert.strictEqual(threads.setCalls.length, 0);
});

test("autoUpdate: log:unsubscribe marks the member out of the group", async () => {
	threads.seed(THREAD_ID, { members: [
		{ userID: LEAVER_ID, name: "Leaver", gender: "MALE", nickname: null, inGroup: true, count: 7 }
	] });
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: LEAVER_ID };
	await runEvent(autoUpdateEvent, autoUpdateCtx());
	assert.strictEqual(threads.store.get(THREAD_ID).members[0].inGroup, false);
});

test("autoUpdate: log:thread-name updates the stored thread name", async () => {
	event.logMessageType = "log:thread-name";
	event.logMessageData = { name: "Renamed Group" };
	await runEvent(autoUpdateEvent, autoUpdateCtx());
	assert.strictEqual(threads.store.get(THREAD_ID).threadName, "Renamed Group");
});

test("autoUpdate: unknown logMessageType is a no-op", async () => {
	event.logMessageType = "log:something-else";
	event.logMessageData = {};
	const handler = await runEvent(autoUpdateEvent, autoUpdateCtx());
	assert.strictEqual(handler, undefined);
	assert.strictEqual(threads.setCalls.length, 0);
});

// ---------------------------------------------------------------------------
// logsbot.js — bot added / kicked notifications to admins
// ---------------------------------------------------------------------------

function logsbotCtx() {
	return {
		usersData, threadsData: threads.threadsData, event, api,
		getLang: makeGetLang(logsbotEvent)
	};
}

test("logsbot: bot added to a group notifies every admin", async () => {
	global.GoatBot.config.adminBot = ["555", "666"];
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [
		{ userFbId: JOINER_ID, fullName: "Joiner" },
		{ userFbId: BOT_ID, fullName: "Goat Bot" }
	] };
	event.author = AUTHOR_ID;
	await runEvent(logsbotEvent, logsbotCtx());
	assert.strictEqual(api.sent.length, 2, "one log message per admin");
	assert.deepStrictEqual(api.sent.map((s) => s.threadID), ["555", "666"]);
	assert.match(api.sent[0].form, /bot has been added to a new group/);
	assert.match(api.sent[0].form, new RegExp(`Added by: User ${AUTHOR_ID}`));
	assert.match(api.sent[0].form, new RegExp(`Group ID: ${THREAD_ID}`));
});

test("logsbot: bot kicked notifies every admin", async () => {
	global.GoatBot.config.adminBot = ["555"];
	event.logMessageType = "log:unsubscribe";
	event.logMessageData = { leftParticipantFbId: BOT_ID };
	event.author = AUTHOR_ID;
	await runEvent(logsbotEvent, logsbotCtx());
	assert.strictEqual(api.sent.length, 1);
	assert.match(api.sent[0].form, /bot has been kicked/);
	assert.match(api.sent[0].form, new RegExp(`Kicked by: User ${AUTHOR_ID}`));
});

test("logsbot: another user added (not the bot) sends nothing", async () => {
	global.GoatBot.config.adminBot = ["555"];
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: JOINER_ID, fullName: "Joiner" }] };
	const handler = await runEvent(logsbotEvent, logsbotCtx());
	assert.strictEqual(handler, undefined);
	assert.strictEqual(api.sent.length, 0);
});

test("logsbot: author is the bot itself — handler returns early, nothing sent", async () => {
	global.GoatBot.config.adminBot = ["555"];
	event.logMessageType = "log:subscribe";
	event.logMessageData = { addedParticipants: [{ userFbId: BOT_ID, fullName: "Goat Bot" }] };
	event.author = BOT_ID;
	await runEvent(logsbotEvent, logsbotCtx());
	assert.strictEqual(api.sent.length, 0);
});

test("logsbot: missing logMessageData — no crash, nothing sent", async () => {
	global.GoatBot.config.adminBot = ["555"];
	event.logMessageType = "log:subscribe";
	delete event.logMessageData;
	await assert.doesNotReject(runEvent(logsbotEvent, logsbotCtx()));
	assert.strictEqual(api.sent.length, 0);
});
