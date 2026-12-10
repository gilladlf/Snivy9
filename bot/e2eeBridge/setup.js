"use strict";
// bot/e2eeBridge/setup.js
//
// Attaches the messenger-e2ee-bridge client to a logged-in bot session
// (opt-in, config.e2eeBridge.enabled). The bridge is a local HTTP API
// (default http://127.0.0.1:8083) driven by a real messenger.com client
// registered as an E2EE device — see ~/workspace/messenger-e2ee-bridge/
// docs/INTEGRATION.md for the full design.
//
//   const bridge = setup({ api, config });
//   if (bridge) startPoller({ client: bridge.client, api, handlerAction,
//                             pollIntervalMs: bridge.pollIntervalMs });
//
// Returns { client, pollIntervalMs } on success, or null when the bridge is
// disabled / unconfigured / unusable — the bot then behaves exactly as
// before (E2EE threads fail fast with E2EE_THREAD, nothing else changes).
// This function never throws for a config problem: it logs and returns null.
// A bridge failure must never take the bot down.
//
// API-KEY RESOLUTION: config.e2eeBridge.apiKey holds the placeholder
// "${E2EE_BRIDGE_API_KEY}", expanded HERE, at the single use site — the same
// pattern database/controller/index.js uses for "${MONGO_URI}". The loaded
// config object is NEVER mutated: login.js writes the config object back to
// config.json on boot and would persist an expanded secret. A literal key
// in config is also accepted (not recommended) — anything that is not a
// ${...} placeholder is used as-is.

const { E2EEBridgeClient } = require("../../Ariyan/src/utils/e2ee-bridge-client.js");

const DEFAULT_BASE_URL = "http://127.0.0.1:8083";
const DEFAULT_POLL_INTERVAL_MS = 500;

// Same placeholder syntax as database/controller/index.js: ${VAR} and
// ${VAR:-default}. Unset vars without a default expand to "".
function expandEnvVars(str) {
	if (typeof str !== "string")
		return str;
	return str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, def) =>
		process.env[name] !== undefined ? process.env[name] : (def !== undefined ? def : ""));
}

function getLog() {
	try {
		if (global.utils && global.utils.log)
			return global.utils.log;
	} catch (_) { /* global not ready yet — fall through to console */ }
	return {
		info: (...a) => console.log("[E2EE_BRIDGE]", ...a),
		warn: (...a) => console.warn("[E2EE_BRIDGE]", ...a),
		err: (...a) => console.error("[E2EE_BRIDGE]", ...a)
	};
}

module.exports = function setup({ api, config, createClient } = {}) {
	const log = getLog();
	const bridgeCfg = (config && config.e2eeBridge) || {};

	if (bridgeCfg.enabled !== true)
		return null; // opt-in: disabled by default, nothing to do.

	if (!api || !api.ctx) {
		log.warn("E2EE_BRIDGE", "e2eeBridge.enabled is true but api.ctx is not available — bridge disabled");
		return null;
	}

	const apiKey = expandEnvVars(bridgeCfg.apiKey);
	if (!apiKey) {
		log.warn("E2EE_BRIDGE", "e2eeBridge.enabled is true but no API key is set — set the E2EE_BRIDGE_API_KEY environment variable (same value as the bridge's BRIDGE_API_KEY) — bridge disabled");
		return null;
	}

	const baseUrl = typeof bridgeCfg.baseUrl === "string" && bridgeCfg.baseUrl.trim()
		? bridgeCfg.baseUrl.trim()
		: DEFAULT_BASE_URL;
	const pollIntervalMs = Number.isFinite(bridgeCfg.pollIntervalMs) && bridgeCfg.pollIntervalMs > 0
		? bridgeCfg.pollIntervalMs
		: DEFAULT_POLL_INTERVAL_MS;

	let client;
	try {
		client = typeof createClient === "function"
			? createClient({ baseUrl, apiKey })
			: new E2EEBridgeClient({ baseUrl, apiKey });
	} catch (err) {
		log.warn("E2EE_BRIDGE", "Could not create the E2EE bridge client — bridge disabled", err && err.message);
		return null;
	}

	// sendMessage.js reads ctx.e2eeBridge (ctx is the same object the lib
	// holds — api.ctx is exposed by loginHelper.js), so no new lib API
	// surface is needed.
	api.ctx.e2eeBridge = client;
	log.info("E2EE_BRIDGE", `E2EE bridge attached (${baseUrl}, poll every ${pollIntervalMs} ms)`);
	return { client, pollIntervalMs };
};
