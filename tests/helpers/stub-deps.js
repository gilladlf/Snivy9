"use strict";
// tests/helpers/stub-deps.js
//
// Module stubs so the whole suite runs WITHOUT `npm install` (there is no
// node_modules in this tree by design). Heavy / native deps (canvas,
// sqlite3, bcrypt, mongoose, sequelize) and every other third-party package
// the bot requires are stubbed here via Module._load. No network is ever
// touched: the axios stub throws unless a test overrides get/post with a
// local mock.
//
// Usage (must run BEFORE requiring any bot module):
//   const { installStubs, withUnrefedTimers } = require("./stub-deps");
//   const { axiosStub } = installStubs();
//   const handlerEvents = withUnrefedTimers(() =>
//     require("../../bot/handler/handlerEvents.js"));

const Module = require("module");
const path = require("path");
const fs = require("fs");

let installed = false;

// ---------------------------------------------------------------------------
// axios — the only stub tests reconfigure per test. mj.js / pinterest.js
// capture this exact object at require time, so reassigning
// axiosStub.get / .post afterwards changes what they call.
// ---------------------------------------------------------------------------
const axiosStub = {
	get: async () => { throw new Error("axios.get not stubbed for this call"); },
	post: async () => { throw new Error("axios.post not stubbed for this call"); },
	put: async () => { throw new Error("axios.put not stubbed for this call"); },
	delete: async () => { throw new Error("axios.delete not stubbed for this call"); },
	create: () => axiosStub,
	defaults: {},
	isAxiosError: () => false
};

// ---------------------------------------------------------------------------
// fs-extra — real node:fs plus the extra helpers, via a Proxy so every
// builtin (readFileSync, existsSync, watch, ...) keeps working.
// ---------------------------------------------------------------------------
const fsExtras = {
	ensureDirSync: (dir) => fs.mkdirSync(dir, { recursive: true }),
	mkdirsSync: (dir) => fs.mkdirSync(dir, { recursive: true }),
	ensureFileSync: (file) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (!fs.existsSync(file)) fs.writeFileSync(file, "");
	},
	removeSync: (target) => fs.rmSync(target, { recursive: true, force: true }),
	copySync: (src, dest) => fs.cpSync(src, dest, { recursive: true }),
	outputFileSync: (file, data) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, data);
	},
	outputJsonSync: (file, data) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(data, null, 2));
	},
	readJsonSync: (file) => JSON.parse(fs.readFileSync(file, "utf8")),
	writeJsonSync: (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2)),
	moveSync: (src, dest) => fs.renameSync(src, dest),
	emptyDirSync: (dir) => {
		fs.mkdirSync(dir, { recursive: true });
		for (const entry of fs.readdirSync(dir))
			fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
	},
	pathExistsSync: (p) => fs.existsSync(p)
};
const fsExtraStub = new Proxy(fs, {
	get(target, prop) {
		if (prop in fsExtras) return fsExtras[prop];
		const value = target[prop];
		return typeof value === "function" ? value.bind(target) : value;
	}
});

// ---------------------------------------------------------------------------
// moment-timezone — chainable stub: moment(x).tz(tz).format(fmt) -> string.
// Only formatting is used by the loaded modules (logger + utils.getTime).
// ---------------------------------------------------------------------------
function makeMomentChain() {
	const chain = {
		tz: () => chain,
		format: () => "01/01/2026 00:00:00",
		utc: () => chain,
		locale: () => chain,
		add: () => chain,
		subtract: () => chain,
		startOf: () => chain,
		endOf: () => chain,
		valueOf: () => Date.now(),
		toDate: () => new Date(),
		toISOString: () => new Date().toISOString(),
		isValid: () => true,
		diff: () => 0,
		clone: () => chain
	};
	return chain;
}
function momentStub() { return makeMomentChain(); }
momentStub.tz = () => makeMomentChain();
momentStub.utc = () => makeMomentChain();
momentStub.duration = () => ({ asMilliseconds: () => 0, humanize: () => "" });

// ---------------------------------------------------------------------------
// canvas (native) — stub context records nothing; drawing calls no-op.
// ---------------------------------------------------------------------------
function makeCanvasContext() {
	const store = {};
	return new Proxy(store, {
		get(target, prop) {
			if (prop in target) return target[prop];
			if (prop === "measureText") return () => ({ width: 0 });
			if (prop === "getImageData") return () => ({ data: [] });
			if (prop === "createLinearGradient" || prop === "createRadialGradient")
				return () => ({ addColorStop: () => {} });
			if (typeof prop === "string") return () => undefined;
			return undefined;
		},
		set(target, prop, value) { target[prop] = value; return true; }
	});
}
const canvasStub = {
	createCanvas: (width = 0, height = 0) => ({
		width, height,
		getContext: () => makeCanvasContext(),
		toBuffer: () => Buffer.alloc(0),
		toDataURL: () => "data:image/png;base64,",
		createPNGStream: () => require("stream").Readable.from([])
	}),
	loadImage: async () => ({ width: 0, height: 0 }),
	registerFont: () => {},
	Image: class { constructor() { this.width = 0; this.height = 0; } }
};

// ---------------------------------------------------------------------------
// cheerio — load() returns a minimal $ that never crashes on traversal.
// ---------------------------------------------------------------------------
function makeCheerioSelection() {
	const sel = () => makeCheerioSelection();
	sel.text = () => "";
	sel.html = () => "";
	sel.attr = () => undefined;
	sel.find = () => sel;
	sel.each = () => sel;
	sel.map = () => ({ get: () => [] });
	sel.first = () => sel;
	sel.eq = () => sel;
	sel.length = 0;
	return sel;
}
const cheerioStub = { load: () => makeCheerioSelection() };

// ---------------------------------------------------------------------------
// ora — spinner stub.
// ---------------------------------------------------------------------------
function oraStub() {
	const spinner = {
		start: () => spinner,
		stop: () => spinner,
		succeed: () => spinner,
		fail: () => spinner,
		warn: () => spinner,
		info: () => spinner,
		text: ""
	};
	return spinner;
}

// ---------------------------------------------------------------------------
// Generic no-op stub (Proxy): any property is a no-op function, any call
// returns another stub. Used for packages only touched at runtime by code
// paths the tests never execute.
// ---------------------------------------------------------------------------
function makeGenericStub(name) {
	const fn = function () { return genericProxy; };
	const genericProxy = new Proxy(fn, {
		get(_target, prop) {
			if (prop === Symbol.toPrimitive) return () => 0;
			if (prop === "then") return undefined; // never look like a promise
			return genericProxy;
		},
		apply: () => genericProxy,
		construct: () => genericProxy
	});
	genericProxy.__stubName = name;
	return genericProxy;
}

// mqtt — handled SPECIALLY below (not via _load): the perf harness plants
// its own fake client in require.cache for the resolved "mqtt" path, and
// _load interception would shadow it. installStubs() instead seeds the
// require cache with this stub, which the harness then overwrites.
class FakeMqttClientStub extends require("events").EventEmitter {
	constructor() { super(); this.connected = false; }
	subscribe(_t, _o, cb) { if (typeof cb === "function") cb(); }
	publish(_t, _m, _o, cb) { if (typeof cb === "function") cb(null); }
	unsubscribe(_t, cb) { if (typeof cb === "function") cb(); }
	end(_f, cb) { if (typeof cb === "function") cb(); }
}
const mqttStub = {
	Client: FakeMqttClientStub,
	connect: () => new FakeMqttClientStub()
};

const STUBS = {
	"axios": axiosStub,
	"fs-extra": fsExtraStub,
	"moment-timezone": momentStub,
	"canvas": canvasStub,
	"cheerio": cheerioStub,
	"ora": oraStub,
	"mime-db": {},
	"lodash": makeGenericStub("lodash"),
	"jimp": { read: async () => ({}), MIME_PNG: "image/png", MIME_JPEG: "image/jpeg" },
	"searchitunes": async () => ({ results: [] }),
	"btch-downloader": makeGenericStub("btch-downloader"),
	"gradient-string": () => (text) => text,
	"chalk": makeGenericStub("chalk"),
	"qs": require("querystring"),
	"form-data": class FormDataStub {
		constructor() { this._fields = {}; }
		append(key, value) { this._fields[key] = value; }
		getHeaders() { return {}; }
		getBuffer() { return Buffer.alloc(0); }
	},
	"tough-cookie": {
		CookieJar: class CookieJarStub {
			getCookiesSync() { return []; }
			setCookie() {}
			getCookieStringSync() { return ""; }
		},
		Cookie: { parse: () => null }
	},
	"axios-cookiejar-support": { wrapper: (client) => client },
	"https-proxy-agent": class HttpsProxyAgentStub { constructor() {} },
	"ws": class WebSocketStub extends require("events").EventEmitter {},
	"duplexify": () => new (require("stream").Duplex)({ read() {}, write(_c, _e, cb) { cb(); } }),
	"totp-generator": () => "000000",
	"undici": { request: async () => { throw new Error("undici stub: no network in tests"); } },
	// Native / heavy deps — never loaded for real in this suite.
	"sqlite3": makeGenericStub("sqlite3"),
	"bcrypt": { hash: async (s) => `stub-hash:${s}`, compare: async () => false, hashSync: (s) => `stub-hash:${s}`, compareSync: () => false },
	"mongoose": makeGenericStub("mongoose"),
	"sequelize": makeGenericStub("sequelize"),
	"socket.io": makeGenericStub("socket.io"),
	"express": makeGenericStub("express"),
	"connect-flash": () => (_req, _res, next) => next(),
	"cookie-parser": () => (_req, _res, next) => next(),
	"eta": { render: () => "" },
	"express-fileupload": () => (_req, _res, next) => next(),
	"express-rate-limit": () => (_req, _res, next) => next(),
	"express-session": () => (_req, _res, next) => next(),
	"passport": makeGenericStub("passport"),
	"passport-local": { Strategy: class {} },
	"node-cron": { schedule: () => ({ stop: () => {} }) },
	"graphql-query-to-json": makeGenericStub("graphql-query-to-json"),
	"jsonlint-mod": { parse: (s) => JSON.parse(s) },
	"yt-search": async () => ({ videos: [] }),
	"@distube/ytdl-core": makeGenericStub("ytdl-core"),
	"websocket-stream": makeGenericStub("websocket-stream"),
	// Ported old-bot commands (2026-11-21) — generic stubs, load-time only.
	"discord-image-generation": makeGenericStub("discord-image-generation"),
	"gifencoder": makeGenericStub("gifencoder"),
	"qrcode": makeGenericStub("qrcode"),
	"request": makeGenericStub("request"),
	"sharp": makeGenericStub("sharp"),
	"systeminformation": makeGenericStub("systeminformation"),
	"tinyurl": makeGenericStub("tinyurl")
};

/**
 * Install the Module._load patch. Idempotent; returns the handles tests
 * may reconfigure (currently only axiosStub).
 */
function installStubs() {
	if (installed) return { axiosStub };
	installed = true;
	const origLoad = Module._load;
	const origResolve = Module._resolveFilename;
	Module._load = function (request, parent, isMain) {
		if (Object.prototype.hasOwnProperty.call(STUBS, request))
			return STUBS[request];
		return origLoad.apply(this, arguments);
	};
	// tests/mqtt-perf-harness.js calls require.resolve("mqtt") (twice) to
	// plant its fake client in the require cache. Point those at a stable
	// synthetic path instead of throwing MODULE_NOT_FOUND.
	Module._resolveFilename = function (request, parent, isMain, options) {
		if (request === "mqtt" || Object.prototype.hasOwnProperty.call(STUBS, request))
			return path.join(__dirname, "__stub__" + request.replace(/[^a-z0-9]+/gi, "_") + ".js");
		return origResolve.apply(this, arguments);
	};
	// Seed the require cache for "mqtt" with the default stub so a plain
	// require("mqtt") works; the perf harness overwrites this entry with
	// its fake client before requiring listenMqtt.
	const mqttPath = path.join(__dirname, "__stub__mqtt.js");
	if (!require.cache[mqttPath])
		require.cache[mqttPath] = { exports: mqttStub };
	return { axiosStub };
}

/**
 * Run fn() while every setInterval created inside it is unref'd, so
 * module-level cleanup timers (SpamTracker, CooldownManager,
 * AnalyticsBatcher, AntiSuspension) cannot keep a `node --test` worker
 * alive after the tests finish. Restores the original setInterval before
 * returning. Only use around synchronous module requires.
 */
function withUnrefedTimers(fn) {
	const origSetInterval = global.setInterval;
	global.setInterval = function (...args) {
		const handle = origSetInterval.apply(this, args);
		if (handle && typeof handle.unref === "function") handle.unref();
		return handle;
	};
	try {
		return fn();
	} finally {
		global.setInterval = origSetInterval;
	}
}

module.exports = { installStubs, withUnrefedTimers, axiosStub, STUBS };
