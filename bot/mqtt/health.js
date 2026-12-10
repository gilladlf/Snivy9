"use strict";
// bot/mqtt/health.js — one health snapshot for BOTH transports.
//
// The bot has two transports (see README): the classic personal-account
// Facebook listener (Ariyan/src/apis/listenMqtt.js) and the optional
// generic-MQTT status bridge (bot/mqtt/bridge.js). This module collects a
// single health object for the dashboard /health endpoint so both are
// reported the same way, without the dashboard needing to know how either
// transport works internally.
//
// The Facebook listener does not expose a health object itself, so the
// login path calls noteFcaConnect() / noteFcaError() / noteFcaReconnect()
// at the right moments (bot/login/login.js). The bridge is registered with
// registerBridge() and its RobustMqttClient.health() is merged in.

const packageJson = (() => {
	try {
		return require("../../package.json");
	} catch (_) {
		return { version: "unknown" };
	}
})();

const startedAt = Date.now();

const fca = {
	connected: false,
	connectCount: 0,
	errorCount: 0,
	reconnectCount: 0,
	lastError: null,
	lastConnectedAt: null,
	lastEventAt: null
};

let bridge = null;

function noteFcaConnect() {
	fca.connected = true;
	fca.connectCount += 1;
	fca.lastConnectedAt = Date.now();
	fca.lastEventAt = Date.now();
}

function noteFcaError(error) {
	fca.connected = false;
	fca.errorCount += 1;
	fca.lastError = String((error && error.message) || error || "unknown error");
	fca.lastEventAt = Date.now();
}

function noteFcaReconnect() {
	fca.reconnectCount += 1;
	fca.lastEventAt = Date.now();
}

function noteFcaDisconnect() {
	fca.connected = false;
	fca.lastEventAt = Date.now();
}

function registerBridge(instance) {
	bridge = instance || null;
	return bridge;
}

function getBridge() {
	return bridge;
}

function getFcaMqtt() {
	return {
		transport: "facebook-mqtt",
		connected: fca.connected,
		connectCount: fca.connectCount,
		errorCount: fca.errorCount,
		reconnectCount: fca.reconnectCount,
		lastError: fca.lastError,
		lastConnectedAt: fca.lastConnectedAt,
		lastEventAt: fca.lastEventAt
	};
}

/**
 * Full health snapshot for the dashboard /health endpoint.
 * @param {Object} [extra] - extra fields to merge (commandCount, ...)
 * @returns {Object} { status, version, uptimeMs, uptimeSeconds, mqtt: { fca, bridge }, ...extra }
 */
function collectHealth(extra = {}) {
	const now = Date.now();
	const bridgeHealth = bridge ? bridge.health() : null;
	const ok = bridgeHealth ? bridgeHealth.connected !== false : true; // FCA alone is not a failure signal (notes are best-effort)
	return {
		status: ok ? "ok" : "degraded",
		version: packageJson.version || "unknown",
		uptimeMs: now - startedAt,
		uptimeSeconds: Math.floor((now - startedAt) / 1000),
		timestamp: new Date(now).toISOString(),
		mqtt: {
			fca: getFcaMqtt(),
			bridge: bridgeHealth
		},
		...extra
	};
}

module.exports = {
	collectHealth,
	noteFcaConnect,
	noteFcaError,
	noteFcaReconnect,
	noteFcaDisconnect,
	registerBridge,
	getBridge,
	getFcaMqtt
};
