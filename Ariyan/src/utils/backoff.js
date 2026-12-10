"use strict";
// Ariyan/src/utils/backoff.js — shared exponential-backoff-with-jitter.
//
// Canonical home of the reconnect-delay math used by the Facebook MQTT
// listener (Ariyan/src/apis/listenMqtt.js) and by the bot's generic
// RobustMqttClient (bot/mqtt/mqttClient.js). It lives here — inside the
// `ariyan` package — because listenMqtt.js is part of that package and must
// not require files outside it; bot/mqtt/backoff.js re-exports this module
// for the bot layer.
//
// Semantics (kept identical to the original listenMqtt implementation):
//   delay = min(base * 1.5^attempt, max) + random(0..jitter)
// attempt counts CONSECUTIVE failures and is reset to 0 on a successful
// connect, so the first reconnect is fast (~base) and a long outage backs
// off to `max` instead of hammering Facebook.

const DEFAULT_BASE_MS = 1500;
const DEFAULT_MAX_MS = 15000;
const DEFAULT_JITTER_MS = 600;
const DEFAULT_FACTOR = 1.5;

function _num(value, fallback) {
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Generic delay for a given attempt number (0 = first retry).
 * @param {number} attempt - consecutive failure count (>= 0)
 * @param {Object} [options]
 * @param {number} [options.baseMs=1500]
 * @param {number} [options.maxMs=15000]
 * @param {number} [options.jitterMs=600] - max random jitter added (0..jitterMs)
 * @param {number} [options.factor=1.5] - exponential growth factor
 * @returns {number} delay in ms, in [base, max + jitterMs]
 */
function backoffDelay(attempt, options = {}) {
	const a = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
	const base = _num(options.baseMs, DEFAULT_BASE_MS);
	const max = _num(options.maxMs, DEFAULT_MAX_MS);
	const jitterCap = Number.isFinite(options.jitterMs) && options.jitterMs >= 0
		? options.jitterMs
		: DEFAULT_JITTER_MS;
	const factor = Number.isFinite(options.factor) && options.factor > 1
		? options.factor
		: DEFAULT_FACTOR;
	const backoff = Math.min(base * Math.pow(factor, a), max);
	const jitter = Math.floor(Math.random() * jitterCap);
	return Math.round(backoff + jitter);
}

/**
 * FCA-compatible signature: reads the attempt count from
 * `ctx._reconnectAttempts` (the field listenMqtt.js already maintains).
 * Drop-in replacement for the local function that used to live in
 * listenMqtt.js — same inputs, same outputs.
 */
function computeBackoffDelay(ctx, baseDelay, maxBackoff, jitterMax) {
	const attempt = (ctx && ctx._reconnectAttempts) || 0;
	return backoffDelay(attempt, {
		baseMs: baseDelay,
		maxMs: maxBackoff,
		jitterMs: jitterMax,
		factor: DEFAULT_FACTOR
	});
}

/**
 * Stateful helper: tracks consecutive failures and hands out the next
 * delay. `reset()` on connect. Used by RobustMqttClient.
 * @param {Object} [options] - same as backoffDelay
 * @returns {{ next: () => number, reset: () => void, readonly attempt: number }}
 */
function createBackoff(options = {}) {
	let attempt = 0;
	return {
		get attempt() {
			return attempt;
		},
		next() {
			const delay = backoffDelay(attempt, options);
			attempt += 1;
			return delay;
		},
		reset() {
			attempt = 0;
		}
	};
}

module.exports = {
	backoffDelay,
	computeBackoffDelay,
	createBackoff,
	DEFAULT_BASE_MS,
	DEFAULT_MAX_MS,
	DEFAULT_JITTER_MS,
	DEFAULT_FACTOR
};
