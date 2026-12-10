"use strict";
// tests/unit/mqtt-health.test.js
//
// Shared health snapshot (bot/mqtt/health.js): the Facebook listener notes
// (connect/error/reconnect) and the optional bridge registration, merged
// into one object for the dashboard /health endpoint.
const { test } = require("node:test");
const assert = require("node:assert");

const { installStubs } = require("../helpers/stub-deps");
installStubs();

const health = require("../../bot/mqtt/health");

test("noteFcaConnect marks the Facebook listener connected", () => {
	const before = health.getFcaMqtt().connectCount;
	health.noteFcaConnect();
	const fca = health.getFcaMqtt();
	assert.equal(fca.connected, true);
	assert.equal(fca.connectCount, before + 1);
	assert.equal(fca.transport, "facebook-mqtt");
	assert.ok(fca.lastConnectedAt);
});

test("noteFcaError records the error and disconnects; noteFcaReconnect counts", () => {
	const beforeErrors = health.getFcaMqtt().errorCount;
	const beforeReconnects = health.getFcaMqtt().reconnectCount;
	health.noteFcaError(new Error("Connection refused: Server unavailable"));
	health.noteFcaReconnect();
	const fca = health.getFcaMqtt();
	assert.equal(fca.connected, false);
	assert.equal(fca.errorCount, beforeErrors + 1);
	assert.equal(fca.reconnectCount, beforeReconnects + 1);
	assert.match(fca.lastError, /Connection refused/);
});

test("collectHealth reports version, uptime, and both transports", () => {
	const snapshot = health.collectHealth({ commands: 12, eventCommands: 3 });
	assert.equal(snapshot.status, "ok");
	assert.equal(typeof snapshot.version, "string");
	assert.ok(snapshot.version.length > 0);
	assert.equal(typeof snapshot.uptimeSeconds, "number");
	assert.ok(snapshot.uptimeMs >= 0);
	assert.equal(snapshot.commands, 12);
	assert.equal(snapshot.eventCommands, 3);
	assert.equal(typeof snapshot.mqtt.fca, "object");
	assert.equal(snapshot.mqtt.bridge, null); // no bridge registered yet
});

test("registerBridge merges the bridge health into the snapshot", () => {
	const fakeBridge = {
		health: () => ({
			enabled: true,
			connected: true,
			state: "connected",
			reconnectCount: 2,
			lastError: null
		})
	};
	health.registerBridge(fakeBridge);
	try {
		const snapshot = health.collectHealth();
		assert.equal(snapshot.mqtt.bridge.connected, true);
		assert.equal(snapshot.mqtt.bridge.reconnectCount, 2);
		assert.equal(snapshot.status, "ok");
	} finally {
		health.registerBridge(null);
	}
	assert.equal(health.collectHealth().mqtt.bridge, null);
});

test("a disconnected bridge degrades the status", () => {
	health.registerBridge({ health: () => ({ enabled: true, connected: false, state: "reconnecting" }) });
	try {
		assert.equal(health.collectHealth().status, "degraded");
	} finally {
		health.registerBridge(null);
	}
});
