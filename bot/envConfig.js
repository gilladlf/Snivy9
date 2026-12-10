"use strict";
// bot/envConfig.js — .env-based config for the main bot.
//
// The main bot keeps most settings in config.json, but secrets do NOT
// belong in a committed JSON file. This module lets the same secrets come
// from the environment (or a local .env file, which is git-ignored and
// never pushed) instead. Environment wins over config.json, so a deploy
// can override a value without editing the file.
//
// Mapping (env var -> config key):
//   MIDJOURNEY_API_KEY     -> config.midjourney.apiKey
//   MONGODB_URI            -> config.database.uriMongodb
//   E2EE_BRIDGE_API_KEY    -> config.e2eeBridge.apiKey
//   MQTT_BROKER_URL        -> config.mqttBridge.url (see bot/mqtt/bridge.js)
//   DASHBOARD_PORT         -> config.dashBoard.port
//   BOT_PREFIX             -> config.prefix
//   SERVER_UPTIME_SOCKET_VERIFY_TOKEN -> config.serverUptime.socket.verifyToken
//   BOT_OWNER_ID           -> config.master, config.adminBot, config.DEV,
//                             config.devUsers (comma-separated Facebook user
//                             IDs; the owner's ID belongs here, NOT in the
//                             shipped config.json, which must stay sanitized)
//   FCA_SIMULATE_TYPING    -> config.optionsFca.simulateTyping ("false" turns
//                             off the artificial typing wait before every send,
//                             which is the main reply-latency cost; the owner
//                             chose speed, so "false" is the fast setting)
//
// Usage in Goat.js (after the config has been loaded):
//   const { loadEnvFile, applyEnvOverrides } = require("./bot/envConfig.js");
//   loadEnvFile();                       // no-op when there is no .env file
//   applyEnvOverrides(global.GoatBot.config);
//
// .env files are parsed WITHOUT a dependency: one KEY=VALUE per line,
// "#" comments, optional quotes, and "export " prefixes are handled. For
// values with spaces or special characters use quotes: KEY="a b".

const fs = require("fs-extra");
const path = require("path");

const DEFAULT_ENV_PATH = path.join(process.cwd(), ".env");

function parseEnvText(text) {
	const values = {};
	for (const rawLine of String(text || "").split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#"))
			continue;
		const withoutExport = line.startsWith("export ")
			? line.slice("export ".length).trim()
			: line;
		const eqIndex = withoutExport.indexOf("=");
		if (eqIndex <= 0)
			continue;
		const key = withoutExport.slice(0, eqIndex).trim();
		let value = withoutExport.slice(eqIndex + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		)
			value = value.slice(1, -1);
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
			values[key] = value;
	}
	return values;
}

/**
 * Load a .env file into process.env (only keys that are not already set).
 * @param {string} [envPath] - path to the .env file (default: <cwd>/.env)
 * @returns {Object} the values that were read ({} when the file is missing)
 */
function loadEnvFile(envPath = DEFAULT_ENV_PATH) {
	try {
		if (!fs.existsSync(envPath))
			return {};
		const values = parseEnvText(fs.readFileSync(envPath, "utf8"));
		for (const [key, value] of Object.entries(values)) {
			if (process.env[key] === undefined)
				process.env[key] = value;
		}
		return values;
	} catch (_) {
		return {}; // a broken .env must never stop the bot from starting
	}
}

/**
 * Apply environment overrides to a loaded config object (mutates it).
 * Only keys that are set in the environment are changed; everything else
 * keeps the config.json value. Returns the same config object.
 * @param {Object} config - global.GoatBot.config (must be an object)
 * @param {Object} [env] - source env object (default: process.env)
 */
function applyEnvOverrides(config, env = process.env) {
	if (!config || typeof config !== "object")
		return config;
	const set = (obj, key, value) => {
		if (value !== undefined && value !== "")
			obj[key] = value;
	};
	if (env.MIDJOURNEY_API_KEY) {
		config.midjourney = config.midjourney || {};
		set(config.midjourney, "apiKey", env.MIDJOURNEY_API_KEY);
	}
	if (env.MONGODB_URI) {
		config.database = config.database || {};
		set(config.database, "uriMongodb", env.MONGODB_URI);
	}
	if (env.E2EE_BRIDGE_API_KEY) {
		config.e2eeBridge = config.e2eeBridge || {};
		set(config.e2eeBridge, "apiKey", env.E2EE_BRIDGE_API_KEY);
	}
	if (env.MQTT_BROKER_URL) {
		config.mqttBridge = config.mqttBridge || {};
		set(config.mqttBridge, "url", env.MQTT_BROKER_URL);
	}
	if (env.DASHBOARD_PORT) {
		config.dashBoard = config.dashBoard || {};
		const port = Number(env.DASHBOARD_PORT);
		if (Number.isFinite(port) && port > 0)
			config.dashBoard.port = port;
	}
	if (env.BOT_PREFIX)
		set(config, "prefix", env.BOT_PREFIX);
	if (env.SERVER_UPTIME_SOCKET_VERIFY_TOKEN) {
		config.serverUptime = config.serverUptime || {};
		config.serverUptime.socket = config.serverUptime.socket || {};
		set(config.serverUptime.socket, "verifyToken", env.SERVER_UPTIME_SOCKET_VERIFY_TOKEN);
	}
	// Owner / admin IDs. The shipped config.json must stay sanitized
	// (placeholders only — see tests/unit/config.test.js), so the owner's
	// real Facebook user ID is supplied here instead. One env var covers
	// master + adminBot + DEV + devUsers (comma-separated for several IDs).
	// Without it the owner is treated as a normal user (role 0): noPrefix
	// does not work for them and owner/admin commands are refused.
	if (env.BOT_OWNER_ID) {
		const ids = String(env.BOT_OWNER_ID).split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
		if (ids.length) {
			config.master = ids;
			config.adminBot = ids;
			config.DEV = ids;
			config.devUsers = ids;
		}
	}
	// Typing simulation. The FCA waits (up to ~1.2s, scaled to the reply
	// length) before every send when this is on. Set FCA_SIMULATE_TYPING
	// to "false" for fast replies (the owner's choice: speed over the
	// human-like typing pause).
	if (env.FCA_SIMULATE_TYPING !== undefined && env.FCA_SIMULATE_TYPING !== "") {
		const v = String(env.FCA_SIMULATE_TYPING).trim().toLowerCase();
		config.optionsFca = config.optionsFca || {};
		config.optionsFca.simulateTyping = !(v === "false" || v === "0" || v === "no" || v === "off");
	}
	return config;
}

module.exports = { loadEnvFile, applyEnvOverrides, parseEnvText };
