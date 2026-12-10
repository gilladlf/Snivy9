"use strict";
// bot/mqtt/mqttClient.js — RobustMqttClient.
//
// A reusable, reconnecting wrapper around the `mqtt` package for GENERIC
// MQTT brokers (status bridges, control topics, home automation, ...).
//
// It is intentionally NOT the Facebook listener: the personal-account
// transport (Ariyan/src/apis/listenMqtt.js) talks to Facebook's edge-chat
// over a hand-rolled WebSocket stream (`new mqtt.Client(streamFactory, ...)`)
// with Facebook-specific session/resume logic, so it cannot be replaced by
// a plain `mqtt.connect()` wrapper. That listener keeps its own reconnect
// logic — but it now shares the backoff math with this client through
// bot/mqtt/backoff.js (see Ariyan/src/utils/backoff.js).
//
// Features:
//   - Auto-reconnect with exponential backoff + jitter (shared backoff
//     module), a max-retry cap, then a long pause before resuming — the
//     same shape as the Facebook listener, so behaviour is consistent.
//   - Connection-state events: "connect", "disconnect", "reconnect"
//     (a retry was scheduled), "offline", "error", "message", "close".
//   - Promise-based publish/subscribe. Publishes made while offline are
//     queued (bounded) and flushed in order on reconnect.
//   - Message deduplication: a TTL-bounded seen-set keyed by the packet's
//     messageId when present, otherwise topic + payload hash. Duplicates
//     never reach handlers. `isDuplicate(key)` is exposed for custom keys.
//   - Topic helpers: `RobustMqttClient.topic(...parts)` joins segments
//     with "/" and strips duplicate slashes.
//   - `health()` — connected, state, reconnect count, last error,
//     last-connected time, uptime, message counters, queue length.
//   - `close()` — stops reconnect timers, ends the client, clears the
//     queue. Safe to call twice.
//   - Dependency injection: pass `mqttImpl` (an object with .connect())
//     to test without a broker; otherwise `require("mqtt")` is loaded
//     lazily on connect() so merely requiring this module never throws.

const { EventEmitter } = require("events");
const crypto = require("crypto");
const { createBackoff } = require("./backoff");
const { createLogger } = require("./logger");

const DEFAULT_MAX_RECONNECT_ATTEMPTS = 100;
const DEFAULT_PAUSE_AFTER_MAX_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_DEDUPE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_DEDUPE_MAX_SIZE = 1000;
const DEFAULT_MAX_QUEUE = 100;

function _topicKey(topic, payload) {
	const body = Buffer.isBuffer(payload)
		? payload
		: Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload ?? ""));
	return `${topic}:${crypto.createHash("sha1").update(body).digest("hex").slice(0, 16)}`;
}

class RobustMqttClient extends EventEmitter {
	constructor(options = {}) {
		super();
		if (!options.url && !options.mqttImpl)
			throw new Error("RobustMqttClient: options.url (broker URL) is required");
		this.url = options.url || null;
		this.mqttImpl = options.mqttImpl || null;
		this.options = {
			clientId: options.clientId
				|| `goatbot_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`,
			username: options.username,
			password: options.password,
			keepalive: options.keepalive || 60,
			connectTimeout: options.connectTimeout || 30000,
			clean: options.clean !== false,
			reconnectPeriod: 0, // we manage reconnects ourselves (backoff)
			baseReconnectMs: options.baseReconnectMs || 1500,
			maxBackoffMs: options.maxBackoffMs || 15000,
			jitterMs: options.jitterMs !== undefined ? options.jitterMs : 600,
			maxReconnectAttempts: options.maxReconnectAttempts || DEFAULT_MAX_RECONNECT_ATTEMPTS,
			pauseAfterMaxMs: options.pauseAfterMaxMs || DEFAULT_PAUSE_AFTER_MAX_MS,
			dedupeTtlMs: options.dedupeTtlMs || DEFAULT_DEDUPE_TTL_MS,
			dedupeMaxSize: options.dedupeMaxSize || DEFAULT_DEDUPE_MAX_SIZE,
			maxQueue: options.maxQueue || DEFAULT_MAX_QUEUE
		};
		this.log = options.logger || createLogger({ prefix: "MQTT" });
		this.state = "idle"; // idle | connecting | connected | reconnecting | paused | closed
		this.startedAt = Date.now();
		this.lastConnectedAt = null;
		this.lastError = null;
		this.reconnectCount = 0; // total reconnect attempts scheduled (cumulative)
		this.consecutiveFailures = 0;
		this.messagesReceived = 0;
		this.messagesPublished = 0;
		this.messagesDropped = 0; // duplicates skipped + queue overflows
		this.duplicatesSkipped = 0;
		this._client = null;
		this._backoff = createBackoff({
			baseMs: this.options.baseReconnectMs,
			maxMs: this.options.maxBackoffMs,
			jitterMs: this.options.jitterMs
		});
		this._reconnectTimer = null;
		this._handlers = new Map(); // topic -> Set<handler>
		this._seen = new Map(); // dedupe key -> timestamp
		this._queue = []; // offline publish queue: { topic, payload, opts }
		this._closing = false;
		this._connectPromise = null;
	}

	// -- topic helpers -------------------------------------------------
	static topic(...parts) {
		return parts
			.filter((p) => p !== undefined && p !== null && String(p) !== "")
			.map((p) => String(p).replace(/^\/+|\/+$/g, ""))
			.filter(Boolean)
			.join("/");
	}

	get connected() {
		return this.state === "connected" && !!this._client && this._client.connected === true;
	}

	// -- connection ----------------------------------------------------
	/**
	 * Connect to the broker. Idempotent: returns the same promise while a
	 * connect is in flight, and resolves immediately when already connected.
	 * Rejects only when the client is closed or the first connect fails
	 * and auto-reconnect is disabled by maxReconnectAttempts === 0.
	 */
	connect() {
		if (this.state === "closed")
			return Promise.reject(new Error("RobustMqttClient: client is closed"));
		if (this.state === "connected" && this._client && this._client.connected)
			return Promise.resolve(this);
		if (this._connectPromise)
			return this._connectPromise;
		this._connectPromise = new Promise((resolve, reject) => {
			this._connectResolve = resolve;
			this._connectReject = reject;
			this._doConnect();
		});
		return this._connectPromise;
	}

	_doConnect() {
		if (this._closing)
			return;
		this.state = "connecting";
		let mqttImpl = this.mqttImpl;
		if (!mqttImpl) {
			try {
				mqttImpl = require("mqtt");
			} catch (err) {
				this._onFatal(new Error(`mqtt package is not installed: ${err.message}`));
				return;
			}
		}
		const connectOpts = {
			clientId: this.options.clientId,
			username: this.options.username,
			password: this.options.password,
			keepalive: this.options.keepalive,
			connectTimeout: this.options.connectTimeout,
			clean: this.options.clean,
			reconnectPeriod: this.options.reconnectPeriod
		};
		let client;
		try {
			client = mqttImpl.connect(this.url, connectOpts);
		} catch (err) {
			this._onFatal(err);
			return;
		}
		this._client = client;
		client.on("connect", () => this._onConnect());
		client.on("message", (topic, payload, packet) => this._onMessage(topic, payload, packet));
		client.on("error", (err) => this._onError(err));
		client.on("close", () => this._onClose());
		client.on("offline", () => this._onOffline());
		client.on("reconnect", () => { /* mqtt.js built-in reconnect is disabled (reconnectPeriod: 0) */ });
	}

	_onConnect() {
		this.state = "connected";
		this.lastConnectedAt = Date.now();
		this.consecutiveFailures = 0;
		this._backoff.reset();
		if (this._reconnectTimer) {
			clearTimeout(this._reconnectTimer);
			this._reconnectTimer = null;
		}
		this.log.info(`connected to ${this.url}`);
		// Re-subscribe (a clean session loses subscriptions on reconnect).
		for (const topic of this._handlers.keys()) {
			try {
				this._client.subscribe(topic, { qos: 1 }, (err) => {
					if (err)
						this.log.warn(`re-subscribe ${topic} failed: ${err.message}`);
				});
			} catch (err) {
				this.log.warn(`re-subscribe ${topic} threw: ${err.message}`);
			}
		}
		this._flushQueue();
		this.emit("connect");
		if (this._connectResolve) {
			this._connectResolve(this);
			this._connectResolve = null;
			this._connectReject = null;
		}
	}

	_onMessage(topic, payload, packet) {
		this.messagesReceived += 1;
		const key = (packet && packet.messageId !== undefined && packet.messageId !== null)
			? `mid:${packet.messageId}`
			: _topicKey(topic, payload);
		if (this.isDuplicate(key)) {
			this.duplicatesSkipped += 1;
			this.messagesDropped += 1;
			return;
		}
		this._seen.set(key, Date.now());
		if (this._seen.size > this.options.dedupeMaxSize) {
			const oldest = this._seen.keys().next().value;
			this._seen.delete(oldest);
		}
		const handlers = this._handlers.get(topic);
		if (handlers) {
			for (const handler of [...handlers]) {
				try {
					handler(topic, payload, packet);
				} catch (err) {
					this.log.error(`handler for ${topic} threw: ${err.message}`);
				}
			}
		}
		this.emit("message", topic, payload, packet);
	}

	_onError(err) {
		this.lastError = err ? String((err && err.message) || err) : "unknown error";
		this.log.error(`error: ${this.lastError}`);
		if (this.listenerCount("error") > 0)
			this.emit("error", err);
	}

	_onClose() {
		if (this._closing)
			return;
		if (this.state === "connected")
			this.log.warn("connection closed");
		this.state = this.state === "closed" ? "closed" : "reconnecting";
		this.emit("disconnect");
		this._scheduleReconnect();
	}

	_onOffline() {
		if (this._closing)
			return;
		this.log.warn("connection went offline");
		this.state = "reconnecting";
		this.emit("offline");
		try {
			if (this._client)
				this._client.end(true);
		} catch (_) { /* already gone */ }
		this._scheduleReconnect();
	}

	_onFatal(err) {
		this.lastError = String((err && err.message) || err);
		this.log.error(`fatal: ${this.lastError}`);
		if (this._connectReject) {
			this._connectReject(err instanceof Error ? err : new Error(this.lastError));
			this._connectResolve = null;
			this._connectReject = null;
		} else if (this.listenerCount("error") > 0) {
			this.emit("error", err);
		}
		this._scheduleReconnect();
	}

	_scheduleReconnect() {
		if (this._closing || this._reconnectTimer)
			return;
		this.consecutiveFailures += 1;
		if (this.consecutiveFailures > this.options.maxReconnectAttempts) {
			this.state = "paused";
			this.log.warn(
				`max reconnect attempts (${this.options.maxReconnectAttempts}) reached — ` +
				`pausing ${Math.round(this.options.pauseAfterMaxMs / 60000)} min before retrying`
			);
			this._reconnectTimer = setTimeout(() => {
				this._reconnectTimer = null;
				this.consecutiveFailures = 0;
				this._backoff.reset();
				this._doConnect();
			}, this.options.pauseAfterMaxMs);
			if (typeof this._reconnectTimer.unref === "function")
				this._reconnectTimer.unref();
			return;
		}
		const delay = this._backoff.next();
		this.reconnectCount += 1;
		this.log.warn(`reconnecting in ${delay}ms (attempt ${this.consecutiveFailures}/${this.options.maxReconnectAttempts})`);
		this.emit("reconnect", { delay, attempt: this.consecutiveFailures });
		this._reconnectTimer = setTimeout(() => {
			this._reconnectTimer = null;
			this._doConnect();
		}, delay);
		if (typeof this._reconnectTimer.unref === "function")
			this._reconnectTimer.unref();
	}

	// -- publish / subscribe -------------------------------------------
	/**
	 * Publish a message. While offline the message is queued (bounded by
	 * maxQueue; oldest is dropped and counted when full) and sent on
	 * reconnect. Returns a promise that resolves when the broker acks the
	 * publish (or when the message is queued while offline).
	 */
	publish(topic, payload, opts = {}) {
		const body = Buffer.isBuffer(payload)
			? payload
			: Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload ?? ""));
		if (!this.connected) {
			if (this._queue.length >= this.options.maxQueue) {
				this._queue.shift();
				this.messagesDropped += 1;
			}
			this._queue.push({ topic, payload: body, opts });
			return Promise.resolve({ queued: true });
		}
		return new Promise((resolve, reject) => {
			try {
				this._client.publish(topic, body, { qos: 1, ...opts }, (err) => {
					if (err) {
						this.lastError = String(err.message || err);
						return reject(err);
					}
					this.messagesPublished += 1;
					resolve({ queued: false });
				});
			} catch (err) {
				reject(err);
			}
		});
	}

	_flushQueue() {
		if (!this._queue.length || !this.connected)
			return;
		const queued = this._queue.splice(0, this._queue.length);
		for (const item of queued) {
			this.publish(item.topic, item.payload, item.opts).catch((err) => {
				this.log.warn(`queued publish to ${item.topic} failed: ${err.message}`);
			});
		}
	}

	/**
	 * Subscribe to a topic. `handler(topic, payload, packet)` runs for each
	 * (non-duplicate) message. Returns a promise resolving when the broker
	 * confirms the subscription (immediately if already connected).
	 */
	subscribe(topic, handler, opts = {}) {
		if (typeof handler !== "function")
			throw new Error("RobustMqttClient.subscribe: handler must be a function");
		if (!this._handlers.has(topic))
			this._handlers.set(topic, new Set());
		this._handlers.get(topic).add(handler);
		if (!this.connected)
			return Promise.resolve({ subscribed: false, queued: true });
		return new Promise((resolve, reject) => {
			try {
				this._client.subscribe(topic, { qos: 1, ...opts }, (err) => {
					if (err)
						return reject(err);
					resolve({ subscribed: true, queued: false });
				});
			} catch (err) {
				reject(err);
			}
		});
	}

	unsubscribe(topic, handler) {
		if (handler && this._handlers.has(topic)) {
			this._handlers.get(topic).delete(handler);
			if (this._handlers.get(topic).size === 0)
				this._handlers.delete(topic);
		} else {
			this._handlers.delete(topic);
		}
		if (this.connected && this._client) {
			try {
				this._client.unsubscribe(topic, () => {});
			} catch (_) { /* ignore */ }
		}
		return Promise.resolve();
	}

	// -- dedupe ----------------------------------------------------------
	/**
	 * True when `key` was seen within the dedupe TTL. Public so callers
	 * can dedupe their own keys (e.g. a Facebook event id) through the
	 * same window.
	 */
	isDuplicate(key) {
		const now = Date.now();
		const seenAt = this._seen.get(key);
		if (seenAt === undefined)
			return false;
		if (now - seenAt > this.options.dedupeTtlMs) {
			this._seen.delete(key);
			return false;
		}
		return true;
	}

	/** Mark a key as seen without going through message handling. */
	markSeen(key) {
		this._seen.set(key, Date.now());
		return this;
	}

	// -- lifecycle -------------------------------------------------------
	/**
	 * Graceful close: stop reconnect timers, end the underlying client,
	 * drop the offline queue (counted), remove listeners. Safe to call
	 * more than once; resolves when the client has ended.
	 */
	async close() {
		if (this.state === "closed")
			return this;
		this._closing = true;
		this.state = "closed";
		if (this._reconnectTimer) {
			clearTimeout(this._reconnectTimer);
			this._reconnectTimer = null;
		}
		const dropped = this._queue.length;
		this._queue.length = 0;
		this.messagesDropped += dropped;
		const client = this._client;
		this._client = null;
		if (this._connectReject) {
			this._connectReject(new Error("RobustMqttClient: closed before connect"));
			this._connectResolve = null;
			this._connectReject = null;
		}
		if (client) {
			await new Promise((resolve) => {
				try {
					client.end(true, () => resolve());
					setTimeout(resolve, 2000).unref?.();
				} catch (_) {
					resolve();
				}
			});
		}
		this.removeAllListeners();
		this.log.info("closed");
		return this;
	}

	// -- health ----------------------------------------------------------
	health() {
		const now = Date.now();
		return {
			connected: this.connected,
			state: this.state,
			url: this.url,
			clientId: this.options.clientId,
			reconnectCount: this.reconnectCount,
			consecutiveFailures: this.consecutiveFailures,
			lastError: this.lastError,
			lastConnectedAt: this.lastConnectedAt,
			uptimeMs: now - this.startedAt,
			uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
			messagesReceived: this.messagesReceived,
			messagesPublished: this.messagesPublished,
			messagesDropped: this.messagesDropped,
			duplicatesSkipped: this.duplicatesSkipped,
			queueLength: this._queue.length,
			subscriptions: this._handlers.size,
			dedupeSize: this._seen.size
		};
	}
}

module.exports = {
	RobustMqttClient,
	DEFAULT_MAX_RECONNECT_ATTEMPTS,
	DEFAULT_PAUSE_AFTER_MAX_MS,
	DEFAULT_DEDUPE_TTL_MS,
	DEFAULT_DEDUPE_MAX_SIZE,
	DEFAULT_MAX_QUEUE
};
