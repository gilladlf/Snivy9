"use strict";
// page-bot/boot.js — boots the SAME GoatBot command engine as Goat.js, but
// with the Facebook Page transport (webhook + Send API) instead of the fca
// personal-account login. No fca code is loaded here.
//
// This module requires repo modules (utils, loadData, loadScripts,
// handlerAction), so it only runs under page-bot/server.js at runtime — it
// is NOT covered by page-bot/tests (those test only the self-contained
// modules). The global setup below mirrors Goat.js field-for-field so the
// handler, loader, and database layers see exactly what they expect.
//
// Deliberately NOT started here (personal-transport only): the fca login /
// MQTT listener, the E2EE bridge (Page messages are not E2EE), the web
// dashboard, auto-uptime pings, and auto-restart (use pm2 instead).

const fs = require("fs-extra");
const path = require("path");
const { ensureConfigFile } = require("../bot/login/defaultConfig.js");
const { GraphClient } = require("./graph.js");
const { createPageApi } = require("./adapter.js");

const ROOT = path.resolve(__dirname, "..");

// TTLMap — same semantics as Goat.js: entries expire after `ttl`, the map
// is capped at `maxSize` (oldest evicted first), expired entries are swept
// on an interval. Used for onReply / onReaction continuations.
class TTLMap extends Map {
	constructor(options = {}) {
		super();
		this.ttl = options.ttl || 3600000;
		this.maxSize = options.maxSize || 1000;
		this.timestamps = new Map();
		this.cleanupInterval = setInterval(() => this._cleanup(), options.cleanupInterval || 60000);
		if (typeof this.cleanupInterval.unref === "function")
			this.cleanupInterval.unref();
	}

	set(key, value) {
		if (this.size >= this.maxSize && !this.has(key)) {
			const oldestKey = this.timestamps.keys().next().value;
			this.delete(oldestKey);
		}
		super.set(key, value);
		this.timestamps.set(key, Date.now());
		return this;
	}

	get(key) {
		const value = super.get(key);
		if (value !== undefined)
			this.timestamps.set(key, Date.now());
		return value;
	}

	delete(key) {
		this.timestamps.delete(key);
		return super.delete(key);
	}

	_cleanup() {
		const now = Date.now();
		const cutoff = now - this.ttl;
		for (const [key, timestamp] of this.timestamps) {
			if (timestamp < cutoff)
				this.delete(key);
		}
	}

	destroy() {
		clearInterval(this.cleanupInterval);
		this.clear();
		this.timestamps.clear();
	}
}

// Console divider, same shape as bot/login/login.js createLine().
function createLine(content, isMaxWidth = false) {
	const widthConsole = process.stdout.columns && process.stdout.columns <= 50
		? process.stdout.columns
		: 50;
	if (!content)
		return Array(isMaxWidth ? process.stdout.columns : widthConsole).fill("─").join("");
	const text = ` ${content.trim()} `;
	const lengthLine = (isMaxWidth ? process.stdout.columns : widthConsole) - text.length;
	let left = Math.floor(lengthLine / 2);
	if (left < 0 || isNaN(left))
		left = 0;
	const line = Array(left).fill("─").join("");
	return line + text + line;
}

function loadJsonOrExit(filePath, log) {
	try {
		return JSON.parse(fs.readFileSync(filePath, "utf8"));
	} catch (err) {
		log.error("PAGEBOT", `Invalid JSON in ${filePath.replace(ROOT, "")}: ${err.message}\nPlease fix it and restart the bot`);
		process.exit(0);
	}
}

async function bootPageBot({ pageAccessToken, logger } = {}) {
	if (!pageAccessToken)
		throw new Error("bootPageBot: pageAccessToken is required");

	// loadScripts + language files resolve paths from process.cwd().
	process.chdir(ROOT);

	const log = logger || require("../logger/log.js");
	const dirConfig = path.normalize(`${ROOT}/config.json`);
	const dirConfigCommands = path.normalize(`${ROOT}/configCommands.json`);
	const dirAccount = path.normalize(`${ROOT}/account.txt`);

	// First run: no config.json yet — create one from the embedded default
	// and exit so the operator can edit it (same as Goat.js).
	if (ensureConfigFile(dirConfig)) {
		log.warn("PAGEBOT", `No config.json found — created a default one at ${dirConfig}.\nEdit master, adminBot, prefix and database in it, then run the bot again.`);
		process.exit(0);
	}

	const config = loadJsonOrExit(dirConfig, log);
	const configCommands = loadJsonOrExit(dirConfigCommands, log);
	if (config.whiteListMode?.whiteListIds && Array.isArray(config.whiteListMode.whiteListIds))
		config.whiteListMode.whiteListIds = config.whiteListMode.whiteListIds.map((id) => id.toString());

	// A Page bot IS an inbox bot: antiInbox would drop every Page message
	// (sender PSID == thread PSID). Force it off in memory only — the file
	// is untouched, so the personal bot keeps its own setting.
	if (config.antiInbox === true) {
		config.antiInbox = false;
		log.warn("PAGEBOT", "config.antiInbox was true — forced off for the Page transport (a Page bot only has an inbox)");
	}

	// ———————————————— GLOBALS (mirrors Goat.js) ———————————————— //
	global.GoatBot = {
		startTime: Date.now() - process.uptime() * 1000,
		commands: new Map(),
		eventCommands: new Map(),
		commandFilesPath: [],
		eventCommandsFilesPath: [],
		aliases: new Map(),
		onFirstChat: new Set(),
		onChat: [],
		onEvent: [],
		onReply: new TTLMap({ ttl: 30 * 60 * 1000, maxSize: 500, cleanupInterval: 60000 }),
		onReaction: new TTLMap({ ttl: 30 * 60 * 1000, maxSize: 500, cleanupInterval: 60000 }),
		onAnyEvent: [],
		config,
		configCommands,
		envCommands: {},
		envEvents: {},
		envGlobal: {},
		reLoginBot: function () { },
		Listening: null,
		oldListening: [],
		callbackListenTime: {},
		storage5Message: [],
		fcaApi: null,
		botID: null
	};

	global.db = {
		allThreadData: [],
		allUserData: [],
		allDashBoardData: [],
		allGlobalData: [],
		threadModel: null,
		userModel: null,
		dashboardModel: null,
		globalModel: null,
		threadsData: null,
		usersData: null,
		dashBoardData: null,
		globalData: null,
		receivedTheFirstMessage: {}
	};

	global.client = {
		dirConfig,
		dirConfigCommands,
		dirAccount,
		countDown: {},
		cache: {},
		database: {
			creatingThreadData: [],
			creatingUserData: [],
			creatingDashBoardData: [],
			creatingGlobalData: []
		},
		commandBanned: configCommands.commandBanned
	};

	global.temp = {
		createThreadData: [],
		createUserData: [],
		createThreadDataError: new Set(),
		contentScripts: {
			cmds: {},
			events: {}
		},
		_addWithLimit(arr, item, maxSize = 1000) {
			arr.push(item);
			if (arr.length > maxSize)
				arr.splice(0, arr.length - maxSize);
		}
	};

	// utils.js reads global.GoatBot.config at load time — globals first.
	global.utils = require("../utils.js");
	global.GoatBot.envGlobal = global.GoatBot.configCommands.envGlobal;
	global.GoatBot.envCommands = global.GoatBot.configCommands.envCommands;
	global.GoatBot.envEvents = global.GoatBot.configCommands.envEvents;

	// ———————————————— PAGE IDENTITY ———————————————— //
	const graph = new GraphClient({ pageAccessToken });
	let pageInfo;
	try {
		pageInfo = await graph.getPageInfo();
	} catch (err) {
		throw new Error(
			`Could not fetch Page info from the Graph API — check PAGE_ACCESS_TOKEN. ` +
			`(${err.message})`
		);
	}
	if (!pageInfo || !pageInfo.id)
		throw new Error("Graph API /me returned no Page id — check PAGE_ACCESS_TOKEN");
	const pageId = String(pageInfo.id);
	const pageName = pageInfo.name || "Page";
	log.info("PAGEBOT", `Page identity: ${pageName} (${pageId})`);

	// ———————————————— TRANSPORT API ———————————————— //
	const api = createPageApi({ graph, pageId, pageName });
	global.GoatBot.fcaApi = api;
	global.GoatBot.botID = pageId;

	// ———————————————— DATA + COMMANDS + HANDLER ———————————————— //
	// These modules read global.utils / global.GoatBot at load time, so they
	// are required here, after the globals exist — same order as login.js.
	const {
		threadModel, userModel, dashBoardModel, globalModel,
		threadsData, usersData, dashBoardData, globalData
	} = await require("../bot/login/loadData.js")(api, createLine);

	await require("../bot/login/loadScripts.js")(
		api, threadModel, userModel, dashBoardModel, globalModel,
		threadsData, usersData, dashBoardData, globalData, createLine
	);

	const handlerAction = require("../bot/handler/handlerAction.js")(
		api, threadModel, userModel, dashBoardModel, globalModel,
		usersData, threadsData, dashBoardData, globalData
	);

	const commandCount = global.GoatBot.commands.size;
	const eventCommandCount = global.GoatBot.eventCommands.size;
	log.info("PAGEBOT", `Loaded ${commandCount} commands + ${eventCommandCount} event commands (Page transport)`);

	async function dispatch(event) {
		try {
			await handlerAction(event);
		} catch (err) {
			log.error("PAGEBOT", `Handler failed for ${event.type} in thread ${event.threadID}`, err);
		}
	}

	return { dispatch, api, graph, pageId, pageName, commandCount, eventCommandCount };
}

module.exports = { bootPageBot, TTLMap, createLine };
