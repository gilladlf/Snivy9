"use strict";
// tests/helpers/globals.js
//
// Bot-global fixtures (global.GoatBot / global.db / global.client /
// global.temp / global.utils) plus mocked data stores and a mocked FCA api.
// No network, no Facebook account.
//
// IMPORTANT: several bot modules capture globals at REQUIRE time
// (handlerCheckData destructures `config`/`log`/`getText` at load;
// utils.js captures `config`). So setupGlobals() creates the objects ONCE
// per test file and resetState() MUTATES them in place — never replace
// global.GoatBot / global.db / global.utils between tests.

const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

// Captured log lines: [{ level, prefix, message }].
const logCapture = { lines: [] };
const captureLog = {
	info: (prefix, message) => { logCapture.lines.push({ level: "info", prefix, message: String(message ?? "") }); },
	warn: (prefix, message) => { logCapture.lines.push({ level: "warn", prefix, message: String(message ?? "") }); },
	err: (prefix, message) => { logCapture.lines.push({ level: "err", prefix, message: String(message ?? "") }); },
	error: (prefix, message) => { logCapture.lines.push({ level: "err", prefix, message: String(message ?? "") }); },
	success: (prefix, message) => { logCapture.lines.push({ level: "success", prefix, message: String(message ?? "") }); },
	master: (prefix, message) => { logCapture.lines.push({ level: "master", prefix, message: String(message ?? "") }); },
	dev: () => {}
};

function defaultConfig() {
	return {
		prefix: "-",
		language: "en",
		timeZone: "Asia/Dhaka",
		nickNameBot: "Goat Bot",
		noPrefix: false,
		master: [],
		adminBot: [],
		devUsers: [],
		premiumUsers: [],
		DEV: [],
		adminOnly: { enable: false, ignoreCommand: [] },
		hideNotiMessage: {},
		database: { autoRefreshThreadInfoFirstTime: false, type: "json" },
		spamProtection: { commandThreshold: 8, timeWindow: 10, banDuration: 24 },
		whiteListMode: { enable: false },
		whiteListModeThread: { enable: false },
		logEvents: { disableAll: true },
		antiInbox: false,
		typingIndicator: { enable: false, duration: 20 },
		// The human reply delay is OFF in tests (it would add 0.8-3s
		// to every dispatch); its bounds are covered by unit tests and
		// its wiring by one dispatch test with tiny bounds.
		replyDelay: { enabled: false },
		midjourney: { apiUrl: "http://127.0.0.1:9", fallbackApiUrl: null, apiKey: "" }
	};
}

// Stub utils for tests that do NOT need the real utils.js (e.g. loading
// command files, which destructure helpers like getStreamFromURL at
// require time). Unknown keys resolve to an async no-op so any
// destructuring at load time succeeds.
function makeStubUtils() {
	const known = {
		log: captureLog,
		getText: (_headOrObj, ..._args) => "",
		getPrefix: (threadID) => {
			const thread = (global.db && global.db.allThreadData || [])
				.find((t) => String(t.threadID) === String(threadID));
			return (thread && thread.data && thread.data.prefix) || global.GoatBot.config.prefix || "-";
		},
		getTime: () => "01/01/2026 00:00:00",
		removeHomeDir: (s) => String(s ?? ""),
		isNumber: (v) => typeof v === "number",
		randomString: (n) => "x".repeat(n || 10),
		getStreamFromURL: async (url) => ({ path: "stub-stream.jpg", url }),
		message: (api, event) => makeFakeMessage(api, event)
	};
	return new Proxy(known, {
		get(target, prop) {
			if (prop in target) return target[prop];
			if (typeof prop === "string") return async () => undefined;
			return undefined;
		}
	});
}

let globalsInstalled = false;

/** Create the bot globals once. Call before requiring bot modules. */
function setupGlobals({ useRealUtils = false } = {}) {
	if (globalsInstalled) return { logCapture };
	globalsInstalled = true;

	global.GoatBot = {
		startTime: Date.now(),
		commands: new Map(),
		eventCommands: new Map(),
		commandFilesPath: [],
		eventCommandsFilesPath: [],
		aliases: new Map(),
		onFirstChat: new Set(),
		onChat: [],
		onEvent: [],
		onAnyEvent: [],
		onReply: new Map(),
		onReaction: new Map(),
		config: defaultConfig(),
		configCommands: { envGlobal: {}, envCommands: {}, envEvents: {} },
		envCommands: {},
		envEvents: {},
		envGlobal: {},
		botID: "999",
		fcaApi: null,
		Listening: null,
		callbackListenTime: {},
		storage5Message: []
	};
	global.db = {
		allThreadData: [],
		allUserData: [],
		allDashBoardData: [],
		allGlobalData: [],
		receivedTheFirstMessage: {}
	};
	global.client = {
		database: { creatingThreadData: [], creatingUserData: [] },
		dirConfig: path.join(ROOT, "config.json"),
		dirConfigCommands: path.join(ROOT, "configCommands.json"),
		countDown: {},
		cache: {}
	};
	global.temp = {
		createThreadDataError: new Set(),
		contentScripts: { cmds: {}, events: {} }
	};

	if (useRealUtils) {
		// Real utils.js, but with its `log` swapped for the capture log so
		// tests can count log lines. Modules that destructure log/getText
		// at require time (handlerCheckData) get the capture log because
		// the Proxy is installed BEFORE they are required.
		const realUtils = require(path.join(ROOT, "utils.js"));
		global.utils = new Proxy(realUtils, {
			get(target, prop) {
				if (prop === "log") return captureLog;
				const value = target[prop];
				return typeof value === "function" ? value.bind(target) : value;
			}
		});
	} else {
		global.utils = makeStubUtils();
	}
	return { logCapture };
}

/** Reset all mutable fixture state in place (call in beforeEach). */
function resetState() {
	const { commands, aliases, onReply, onReaction, eventCommands } = global.GoatBot;
	commands.clear();
	aliases.clear();
	onReply.clear();
	onReaction.clear();
	eventCommands.clear();
	global.GoatBot.onChat.length = 0;
	global.GoatBot.onEvent.length = 0;
	global.GoatBot.onAnyEvent.length = 0;
	global.GoatBot.onFirstChat.clear();
	delete global.GoatBot._cmdNameCache;
	// Reset config in place (modules captured this object at require time).
	const fresh = defaultConfig();
	for (const key of Object.keys(global.GoatBot.config)) delete global.GoatBot.config[key];
	Object.assign(global.GoatBot.config, fresh);
	global.GoatBot.configCommands = { envGlobal: {}, envCommands: {}, envEvents: {} };

	global.db.allThreadData.length = 0;
	global.db.allUserData.length = 0;
	global.db.allDashBoardData.length = 0;
	global.db.allGlobalData.length = 0;
	for (const key of Object.keys(global.db.receivedTheFirstMessage))
		delete global.db.receivedTheFirstMessage[key];
	global.client.database.creatingThreadData.length = 0;
	global.client.database.creatingUserData.length = 0;
	global.client.countDown = {};
	global.temp.createThreadDataError.clear();
	global.temp.expiredPremiumUsers = [];
	logCapture.lines.length = 0;

	// Shared cooldown singleton (if already loaded in this file). The
	// require is wrapped so the singleton's 60s cleanup interval is
	// unref'd even when resetState() triggers the FIRST load (beforeEach
	// runs before any test requires it) — otherwise `node --test` hangs.
	try {
		const { withUnrefedTimers } = require("./stub-deps");
		withUnrefedTimers(() => require(path.join(ROOT, "func", "cooldownManager.js"))).clear();
	} catch (_) { /* not loaded yet in this file */ }
}

/** Seed one thread + one user into global.db (as handlerCheckData would). */
function seedThreadAndUser(threadID, senderID, { isGroup = true, adminIDs = [] } = {}) {
	const thread = {
		threadID: String(threadID),
		threadName: isGroup ? "Test Group" : "Test User",
		adminIDs,
		banned: { status: false },
		data: {},
		settings: {}
	};
	const user = {
		userID: String(senderID),
		name: "Test User",
		money: 0,
		banned: { status: false },
		data: {}
	};
	global.db.allThreadData.push(thread);
	global.db.allUserData.push(user);
	global.db.receivedTheFirstMessage[String(threadID)] = true;
	return { thread, user };
}

/** In-memory usersData / threadsData / globalData / dashBoardData mocks. */
function makeDataStores() {
	const globalStore = new Map();
	const usersData = {
		create: async (id) => {
			const user = { userID: String(id), name: "Test User", money: 0, banned: { status: false }, data: {} };
			global.db.allUserData.push(user);
			return user;
		},
		subtractMoney: async () => {},
		get: async (id) => global.db.allUserData.find((u) => String(u.userID) === String(id))
	};
	const threadsData = {
		create: async (id) => {
			const thread = { threadID: String(id), threadName: "Test", adminIDs: [], banned: { status: false }, data: {}, settings: {} };
			global.db.allThreadData.push(thread);
			return thread;
		},
		refreshInfo: async () => {},
		get: async (id) => global.db.allThreadData.find((t) => String(t.threadID) === String(id))
	};
	const globalData = {
		get: async (key, _field, def) => (globalStore.has(key) ? globalStore.get(key) : def),
		set: async (key, value) => { globalStore.set(key, value); }
	};
	const dashBoardData = { get: async () => null, set: async () => {} };
	return { usersData, threadsData, globalData, dashBoardData };
}

let mockMessageCounter = 0;

/**
 * Mocked FCA api. sendMessage records every call and resolves with a fake
 * messageID (callback style also supported, like the real API).
 */
function makeMockApi({ threadInfo = null } = {}) {
	const api = {
		sent: [],
		unsent: [],
		reactions: [],
		typing: [],
		sendMessage: function (form, threadID, callback, replyToMessage) {
			const messageID = "mid.mock." + (++mockMessageCounter);
			api.sent.push({ form, threadID: String(threadID), replyToMessage, messageID });
			const result = { messageID, threadID: String(threadID) };
			if (typeof callback === "function") callback(null, result);
			return Promise.resolve(result);
		},
		unsendMessage: async (messageID, callback) => {
			api.unsent.push(messageID);
			if (typeof callback === "function") callback(null);
		},
		setMessageReaction: async (emoji, messageID, callback) => {
			api.reactions.push({ emoji, messageID });
			if (typeof callback === "function") callback(null);
		},
		sendTypingIndicator: async (on, threadID) => { api.typing.push({ on, threadID }); },
		getUserInfo: async (id) => ({ [String(id)]: { name: "Test User" } }),
		getThreadInfo: async (id) => threadInfo || { threadID: String(id), isGroup: true, threadName: "Test" },
		getThreadHistory: async () => [],
		markAsRead: (_t, cb) => { if (typeof cb === "function") cb(null); },
		markAsDelivered: () => {}
	};
	return api;
}

/** Minimal message object (same shape as utils.message) for stub-utils tests. */
function makeFakeMessage(api, event) {
	return {
		send: async (form) => api.sendMessage(form, event.threadID),
		reply: async (form) => api.sendMessage(form, event.threadID, undefined, event.messageID),
		unsend: async (messageID) => api.unsendMessage(messageID),
		reaction: async (emoji, messageID) => api.setMessageReaction(emoji, messageID),
		err: async () => {},
		error: async () => {}
	};
}

module.exports = {
	ROOT,
	logCapture,
	captureLog,
	setupGlobals,
	resetState,
	seedThreadAndUser,
	makeDataStores,
	makeMockApi,
	makeFakeMessage,
	defaultConfig
};
