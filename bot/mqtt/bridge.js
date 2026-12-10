"use strict";
// bot/mqtt/bridge.js — optional status bridge to a generic MQTT broker.
//
// Gated by the MQTT_BROKER_URL environment variable (or
// config.mqttBridge.url). When unset, nothing connects and nothing is
// published — the Facebook transport keeps working on its own. When set,
// the bridge:
//   - publishes a health snapshot to `goatbot/<botID>/health` every
//     60 seconds (retained), so an external monitor can watch the bot
//     without polling an HTTP endpoint;
//   - subscribes to `goatbot/<botID>/control` and answers ONLY `ping`
//     and `status` (replying on `goatbot/<botID>/control/reply`).
//
// SECURITY: the control topic deliberately has NO restart/stop/exec
// command. Anyone with broker access could publish to it, and a restart
// command would be a remote code-execution-shaped footgun. If remote
// control is ever wanted, it needs authenticated, signed commands — not a
// plain topic.
//
// Usage:
//   const { startBridge } = require("./bot/mqtt/bridge.js");
//   const bridge = await startBridge({ botID, mqttImpl }); // null if disabled
//   await bridge.stop(); // on graceful shutdown

const { RobustMqttClient } = require("./mqttClient");
const { createLogger } = require("./logger");
const { registerBridge, collectHealth } = require("./health");

const DEFAULT_PUBLISH_INTERVAL_MS = 60 * 1000;

function _botTopic(botID, suffix) {
	return RobustMqttClient.topic("goatbot", botID || "default", suffix);
}

function startBridge(options = {}) {
	const url = options.url || process.env.MQTT_BROKER_URL || null;
	if (!url)
		return null; // disabled — nothing to do
	const log = options.logger || createLogger({ prefix: "MQTT:BRIDGE" });
	const botID = String(options.botID || "default");
	const publishIntervalMs = options.publishIntervalMs || DEFAULT_PUBLISH_INTERVAL_MS;
	const client = new RobustMqttClient({
		url,
		clientId: options.clientId || `goatbot_bridge_${botID}_${Date.now().toString(36)}`,
		username: options.username || process.env.MQTT_USERNAME || undefined,
		password: options.password || process.env.MQTT_PASSWORD || undefined,
		mqttImpl: options.mqttImpl, // injected by tests; otherwise real mqtt package
		logger: log.child("CLIENT"),
		baseReconnectMs: options.baseReconnectMs,
		maxBackoffMs: options.maxBackoffMs
	});
	const healthTopic = _botTopic(botID, "health");
	const controlTopic = _botTopic(botID, "control");
	const replyTopic = _botTopic(botID, "control/reply");
	let timer = null;
	let started = false;

	async function publishHealth() {
		try {
			const snapshot = collectHealth();
			await client.publish(healthTopic, snapshot, { retain: true });
		} catch (err) {
			log.warn(`health publish failed: ${err.message}`);
		}
	}

	async function onControl(topic, payload) {
		let message = String(payload || "").trim();
		try {
			const parsed = JSON.parse(message);
			message = String(parsed.command || parsed.cmd || message);
		} catch (_) { /* plain-text command */ }
		const command = message.toLowerCase();
		if (command !== "ping" && command !== "status")
			return; // unknown / unsupported commands are ignored, never executed
		try {
			await client.publish(replyTopic, {
				command,
				ok: true,
				result: command === "ping" ? "pong" : collectHealth(),
				timestamp: new Date().toISOString()
			});
		} catch (err) {
			log.warn(`control reply failed: ${err.message}`);
		}
	}

	const bridge = {
		client,
		healthTopic,
		controlTopic,
		replyTopic,
		health() {
			return {
				enabled: true,
				...client.health(),
				healthTopic,
				controlTopic,
				publishIntervalMs
			};
		},
		async stop() {
			if (!started)
				return;
			started = false;
			if (timer) {
				clearInterval(timer);
				timer = null;
			}
			await client.close();
			log.info("bridge stopped");
		}
	};

	return client.connect()
		.then(async () => {
			await client.subscribe(controlTopic, onControl);
			await publishHealth();
			timer = setInterval(publishHealth, publishIntervalMs);
			if (typeof timer.unref === "function")
				timer.unref();
			started = true;
			registerBridge(bridge);
			log.info(`bridge started — health on ${healthTopic}, control on ${controlTopic}`);
			return bridge;
		})
		.catch((err) => {
			log.error(`bridge failed to start: ${err.message}`);
			return null;
		});
}

module.exports = { startBridge, _botTopic };
