// tests/mqtt-perf-harness.js
//
// Mocked listen-path performance harness — NO real Facebook connection.
// Measures the message-receive -> dispatch -> reply path with fixed, fake
// network delays so before/after numbers are comparable:
//
//   A. parseDelta with N photo attachments (resolvePhotoUrl mocked at 100 ms each)
//   B. handlerCheckData first message from a new thread + new user (creates mocked at 100 ms each)
//   C. listenMqtt cold start vs session resume (getSeqID mocked at 300 ms)
//   D. end-to-end dispatch: parseDelta -> handlerAction -> command onStart,
//      plus the number of thread-info fetches on a first message
//
// Usage (from a checkout WITH node_modules installed):
//   node tests/mqtt-perf-harness.js --label baseline
//   node tests/mqtt-perf-harness.js --label after
// Results print to stdout and are written to perf-results-<label>.json in cwd.
//
// The mocked delays (100 ms / 300 ms) stand in for real Facebook round trips;
// they are the same for every run, so the DELTA between runs is what matters.
"use strict";

const path = require("path");
const { EventEmitter } = require("events");

const ROOT = path.join(__dirname, "..");
const label = (process.argv.find((a, i) => process.argv[i - 1] === "--label") || "run");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Minimal globals (utils.js / handlers read these at require time)
// ---------------------------------------------------------------------------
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
	config: {
		prefix: "-",
		language: "en",
		timeZone: "Asia/Dhaka",
		nickNameBot: "Goat Bot",
		noPrefix: false,
		master: [],
		adminBot: [],
		devUsers: [],
		premiumUsers: [],
		adminOnly: { enable: false, ignoreCommand: [] },
		hideNotiMessage: {},
		database: { autoRefreshThreadInfoFirstTime: true, type: "json" },
		spamProtection: { commandThreshold: 8, timeWindow: 10, banDuration: 24 },
		whiteListMode: { enable: false },
		whiteListModeThread: { enable: false },
		logEvents: { disableAll: true }
	},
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
global.utils = require(path.join(ROOT, "utils.js"));

// ---------------------------------------------------------------------------
// Fake mqtt module (stubbed into the require cache BEFORE listenMqtt loads)
// ---------------------------------------------------------------------------
const publishedTopics = []; // [{ topic, at }]
let fakeClientInstance = null;

class FakeMqttClient extends EventEmitter {
	constructor(_streamBuilder, _options) {
		super();
		this.options = _options;
		this.connected = false;
		this.publishes = [];
		fakeClientInstance = this;
		// Handlers are attached after construction; emit connect on next tick.
		setImmediate(() => {
			this.connected = true;
			this.emit("connect");
		});
	}
	subscribe(_topics, _opts, cb) { if (typeof cb === "function") cb(); }
	publish(topic, message, opts, cb) {
		if (typeof opts === "function") { cb = opts; opts = {}; }
		this.publishes.push({ topic, message: String(message) });
		publishedTopics.push({ topic, at: Date.now() });
		if (typeof cb === "function") cb(null);
	}
	unsubscribe(_t, cb) { if (typeof cb === "function") cb(); }
	end(force, cb) {
		this.connected = false;
		if (typeof force === "function") force();
		else if (typeof cb === "function") cb();
		setImmediate(() => this.emit("close"));
	}
}
const mqttPaths = new Set([
	require.resolve("mqtt"),
	// listenMqtt.js resolves 'mqtt' from Ariyan/src/apis/ — npm installs a nested
	// copy at Ariyan/node_modules, so stub that resolution too.
	require.resolve("mqtt", { paths: [path.join(ROOT, "Ariyan/src/apis")] })
]);
for (const p of mqttPaths) {
	require.cache[p] = { exports: { Client: FakeMqttClient, connect: () => new FakeMqttClient() } };
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------
const GETSEQ_DELAY_MS = 300; // mocked GraphQL round trip for getSeqID
const RESOLVE_DELAY_MS = 100; // mocked resolvePhotoUrl round trip
const CREATE_DELAY_MS = 100; // mocked threadsData/usersData.create round trip

function makeDefaultFuncs() {
	return {
		post: async (url, _jar, form) => {
			await sleep(GETSEQ_DELAY_MS);
			const body = typeof form?.queries === "string" ? form.queries : "";
			if (body.includes("3336396659757871")) {
				return {
					statusCode: 200,
					body: [
						{ o0: { data: { viewer: { message_threads: { sync_sequence_id: "424242" } } } } },
						{ successful_results: 1 }
					]
				};
			}
			return { statusCode: 200, body: {} };
		},
		postFormData: async () => ({ statusCode: 200, body: {} }),
		get: async () => ({ statusCode: 200, body: {} })
	};
}

function makeCtx() {
	return {
		userID: "999",
		clientID: "test-client-id",
		jar: {
			getCookiesSync: () => [],
			setCookie: () => {}
		},
		globalOptions: {
			online: true,
			selfListen: false,
			listenEvents: true,
			autoMarkDelivery: false,
			autoMarkRead: false,
			autoReconnect: true,
			simulateTyping: false,
			userAgent: "Mozilla/5.0 (harness)"
		},
		region: null,
		mqttEndpoint: null,
		lastSeqId: null,
		syncToken: undefined,
		firstListen: true,
		loggedIn: true,
		cache: new Map(),
		validator: {
			isValidMessage: () => true,
			validateIDArray: () => true,
			isValidThreadID: () => true
		}
	};
}

function makeApi() {
	return {
		markAsReadAll: async () => {},
		markAsRead: (_t, cb) => { if (typeof cb === "function") cb(null); },
		markAsDelivered: () => {},
		// Dual API like the real resolvePhotoUrl (Ariyan/src/apis/resolvePhotoUrl.js):
		// returns a Promise AND calls the callback. Both must observe the delay,
		// or the parallel (promise) path measures 0 ms.
		resolvePhotoUrl: (fbid, cb) => new Promise((resolve) => {
			setTimeout(() => {
				const url = `https://example.com/photo/${fbid}.jpg`;
				if (typeof cb === "function") cb(null, url);
				resolve(url);
			}, RESOLVE_DELAY_MS);
		}),
		getCurrentUserID: () => "999",
		sendMessage: (_m, _t, cb) => { if (typeof cb === "function") cb(null, { messageID: "mid.sent" }); },
		getUserInfo: async (id) => ({ [id]: { name: "Test User" } }),
		getThreadInfo: async (id) => ({ threadID: String(id), isGroup: true, threadName: "T" }),
		sendTypingIndicator: async () => {}
	};
}

function newMessageDelta({ body, threadFbId, attachments = [], senderID = "200000000000001" }) {
	return {
		delta: {
			class: "NewMessage",
			threadKey: { threadFbId },
			messageMetadata: {
				actorFbId: senderID,
				messageId: `mid.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`,
				timestamp: Date.now(),
				offlineThreadingId: String(Date.now()),
				threadKey: { threadFbId }
			},
			body,
			attachments,
			participants: [senderID]
		}
	};
}

function photoAttachment(fbid) {
	return {
		fbid,
		mercury: {
			attach_type: "photo",
			metadata: { fbid, url: "", dimensions: "800,600" }
		}
	};
}

// ---------------------------------------------------------------------------
// Test A: parseDelta photo resolution
// ---------------------------------------------------------------------------
async function testA() {
	const { parseDelta } = require(path.join(ROOT, "Ariyan/src/apis/mqttDeltaValue"));
	const api = makeApi();
	const ctx = makeCtx();
	const defaultFuncs = makeDefaultFuncs();
	const times = [];
	for (let i = 0; i < 3; i++) {
		const v = newMessageDelta({
			body: "photo message",
			threadFbId: "100000000000001",
			attachments: [photoAttachment("p1"), photoAttachment("p2"), photoAttachment("p3")]
		});
		const t0 = Date.now();
		await new Promise((resolve, reject) => {
			const to = setTimeout(() => reject(new Error("parseDelta timed out (callback never fired)")), 5000);
			parseDelta(defaultFuncs, api, ctx, (err, event) => {
				clearTimeout(to);
				if (err) return reject(err);
				if (!event || event.body !== "photo message") return reject(new Error("unexpected event"));
				resolve();
			}, v);
		});
		times.push(Date.now() - t0);
	}
	return { name: "A parseDelta 3-photo message (ms)", times, median: median(times) };
}

// ---------------------------------------------------------------------------
// Test B: handlerCheckData first message (new thread + new user)
// ---------------------------------------------------------------------------
async function testB() {
	const handlerCheckDB = require(path.join(ROOT, "bot/handler/handlerCheckData"));
	const times = [];
	for (let i = 0; i < 3; i++) {
		const tid = `30000000000000${i}`;
		const sid = `40000000000000${i}`;
		const threadsData = {
			create: async (id) => {
				await sleep(CREATE_DELAY_MS);
				const t = { threadID: String(id), threadName: "T" };
				global.db.allThreadData.push(t);
				return t;
			}
		};
		const usersData = {
			create: async (id) => {
				await sleep(CREATE_DELAY_MS);
				const u = { userID: String(id), name: "U" };
				global.db.allUserData.push(u);
				return u;
			}
		};
		const t0 = Date.now();
		await handlerCheckDB(usersData, threadsData, { threadID: tid, senderID: sid });
		times.push(Date.now() - t0);
	}
	return { name: "B handlerCheckData new thread+user (ms)", times, median: median(times) };
}

// ---------------------------------------------------------------------------
// Test C: listenMqtt cold vs resume
// ---------------------------------------------------------------------------
async function testC() {
	const listenFactory = require(path.join(ROOT, "Ariyan/src/apis/listenMqtt"));
	const defaultFuncs = makeDefaultFuncs();
	const api = makeApi();
	const ctx = makeCtx();
	const events = [];
	const listen = listenFactory(defaultFuncs, api, ctx);

	// Cold start: no syncToken -> getSeqID HTTP round trip, then create_queue.
	publishedTopics.length = 0;
	const tCold0 = Date.now();
	const emitter = listen((err, event) => { if (event) events.push(event); });
	const coldPublish = await waitForPublish(["/messenger_sync_create_queue", "/messenger_sync_get_diffs"], 10000);
	const coldMs = Date.now() - tCold0;

	// Simulate a /t_ms delivery so the session has a syncToken + lastSeqId.
	const client = fakeClientInstance;
	client.emit("message", "/t_ms", Buffer.from(JSON.stringify({
		firstDeltaSeqId: 500,
		syncToken: "mock-sync-token-abc",
		lastIssuedSeqId: "500",
		deltas: []
	})));
	await sleep(50);
	const hadToken = ctx.syncToken === "mock-sync-token-abc";

	// Stop, then re-listen (what the 30-min auto-cycle and the hourly bot
	// restart do). A resume-capable build skips getSeqID here.
	await emitter.stopListeningAsync();
	publishedTopics.length = 0;
	const tResume0 = Date.now();
	const emitter2 = listen((err, event) => { if (event) events.push(event); });
	const resumePublish = await waitForPublish(["/messenger_sync_create_queue", "/messenger_sync_get_diffs"], 10000);
	const resumeMs = Date.now() - tResume0;
	await emitter2.stopListeningAsync();

	return {
		name: "C listenMqtt reconnect (ms)",
		coldMs,
		coldTopic: coldPublish.topic,
		resumeMs,
		resumeTopic: resumePublish.topic,
		hadTokenBeforeRelisten: hadToken,
		resumed: resumePublish.topic === "/messenger_sync_get_diffs"
	};
}

async function waitForPublish(topics, timeoutMs) {
	const t0 = Date.now();
	while (Date.now() - t0 < timeoutMs) {
		const hit = publishedTopics.find((p) => topics.includes(p.topic));
		if (hit) return hit;
		await sleep(10);
	}
	throw new Error(`timed out waiting for publish to ${topics.join(" or ")}`);
}

// ---------------------------------------------------------------------------
// Test D: end-to-end dispatch + first-message thread-info fetch count
// ---------------------------------------------------------------------------
async function testD() {
	const api = makeApi();
	let threadInfoFetches = 0;
	const threadsData = {
		create: async (id) => {
			threadInfoFetches++; // real create() fetches getThreadInfo
			await sleep(CREATE_DELAY_MS);
			const t = {
				threadID: String(id), threadName: "Group", adminIDs: [],
				banned: { status: false }, data: {}, settings: {}
			};
			global.db.allThreadData.push(t);
			return t;
		},
		refreshInfo: async (_id) => {
			threadInfoFetches++; // real refreshInfo() fetches getThreadInfo
			await sleep(CREATE_DELAY_MS);
		}
	};
	const usersData = {
		create: async (id) => {
			const u = { userID: String(id), name: "U", money: 0, banned: { status: false }, data: {} };
			global.db.allUserData.push(u);
			return u;
		}
	};
	const globalData = {
		get: async () => ({}),
		set: async () => {}
	};
	const dashBoardData = { get: async () => null };

	// Register a test command.
	let commandRanAt = 0;
	global.GoatBot.commands.set("pingtest", {
		config: { name: "pingtest", role: 0, countDown: 0, category: "test" },
		onStart: async () => { commandRanAt = Date.now(); }
	});

	const handlerAction = require(path.join(ROOT, "bot/handler/handlerAction"))(
		api, null, null, null, null, usersData, threadsData, dashBoardData, globalData
	);
	const { parseDelta } = require(path.join(ROOT, "Ariyan/src/apis/mqttDeltaValue"));
	const ctx = makeCtx();
	const defaultFuncs = makeDefaultFuncs();

	// D1: known thread + known user, "-pingtest" text message.
	const knownTid = "100000000000001";
	const knownSid = "200000000000001";
	global.db.allThreadData.push({
		threadID: knownTid, threadName: "Group", adminIDs: [],
		banned: { status: false }, data: {}, settings: {}
	});
	global.db.allUserData.push({
		userID: knownSid, name: "U", money: 0, banned: { status: false }, data: {}
	});
	global.db.receivedTheFirstMessage[knownTid] = true;

	const d1Times = [];
	for (let i = 0; i < 3; i++) {
		// Fresh sender per iteration: cooldown is per (command, sender) and
		// countDown 0 falls back to the 1 s default cooldown, so re-using one
		// sender would make iterations 2-3 hit the cooldown and never run.
		const iterSid = `20000000000001${i}`;
		if (!global.db.allUserData.some((u) => u.userID === iterSid)) {
			global.db.allUserData.push({ userID: iterSid, name: "U", money: 0, banned: { status: false }, data: {} });
		}
		commandRanAt = 0;
		const t0 = Date.now();
		await new Promise((resolve, reject) => {
			const to = setTimeout(() => reject(new Error("D1 dispatch timed out")), 5000);
			const v = newMessageDelta({ body: "-pingtest", threadFbId: knownTid, senderID: iterSid });
			parseDelta(defaultFuncs, api, ctx, async (err, event) => {
				if (err) { clearTimeout(to); return reject(err); }
				try {
					await handlerAction(event);
				} catch (e) { clearTimeout(to); return reject(e); }
				// handlerAction dispatches onStart without awaiting it; poll.
				const poll = setInterval(() => {
					if (commandRanAt) {
						clearInterval(poll);
						clearTimeout(to);
						resolve();
					}
				}, 5);
			}, v);
		});
		d1Times.push(commandRanAt - t0);
	}

	// D2: brand-new thread, first message — count thread-info fetches.
	threadInfoFetches = 0;
	const newTid = "100000000000099";
	const newSid = "200000000000099";
	global.db.allUserData.push({
		userID: newSid, name: "U2", money: 0, banned: { status: false }, data: {}
	});
	await new Promise((resolve, reject) => {
		const to = setTimeout(() => reject(new Error("D2 dispatch timed out")), 5000);
		const v = newMessageDelta({ body: "-pingtest", threadFbId: newTid, senderID: newSid });
		parseDelta(defaultFuncs, api, ctx, async (err, event) => {
			if (err) { clearTimeout(to); return reject(err); }
			try {
				await handlerAction(event);
			} catch (e) { clearTimeout(to); return reject(e); }
			await sleep(300); // let the async dispatch settle
			clearTimeout(to);
			resolve();
		}, v);
	});

	return {
		name: "D end-to-end dispatch (ms) + first-message fetches",
		d1Times,
		d1Median: median(d1Times),
		firstMessageThreadInfoFetches: threadInfoFetches
	};
}

function median(arr) {
	const s = [...arr].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
}

(async () => {
	const results = { label, delays: { getSeqID: GETSEQ_DELAY_MS, resolvePhotoUrl: RESOLVE_DELAY_MS, create: CREATE_DELAY_MS }, tests: {} };
	try {
		results.tests.A = await testA();
		console.log("A done:", JSON.stringify(results.tests.A));
		results.tests.B = await testB();
		console.log("B done:", JSON.stringify(results.tests.B));
		results.tests.C = await testC();
		console.log("C done:", JSON.stringify(results.tests.C));
		results.tests.D = await testD();
		console.log("D done:", JSON.stringify(results.tests.D));
	} catch (err) {
		console.error("HARNESS ERROR:", err);
		results.error = String(err && err.stack || err);
	}
	const outFile = path.join(process.cwd(), `perf-results-${label}.json`);
	require("fs").writeFileSync(outFile, JSON.stringify(results, null, 2));
	console.log(`\nWrote ${outFile}`);
	console.log(JSON.stringify(results, null, 2));
	process.exit(results.error ? 1 : 0);
})();
