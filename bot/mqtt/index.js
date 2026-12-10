"use strict";
// bot/mqtt/index.js — barrel export for the MQTT layer.
const { RobustMqttClient } = require("./mqttClient");
const { backoffDelay, computeBackoffDelay, createBackoff } = require("./backoff");
const { createLogger } = require("./logger");
const {
	collectHealth,
	noteFcaConnect,
	noteFcaError,
	noteFcaReconnect,
	noteFcaDisconnect,
	registerBridge,
	getBridge,
	getFcaMqtt
} = require("./health");
const { startBridge } = require("./bridge");

module.exports = {
	RobustMqttClient,
	backoffDelay,
	computeBackoffDelay,
	createBackoff,
	createLogger,
	collectHealth,
	noteFcaConnect,
	noteFcaError,
	noteFcaReconnect,
	noteFcaDisconnect,
	registerBridge,
	getBridge,
	getFcaMqtt,
	startBridge
};
