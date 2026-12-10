"use strict";
// tests/unit/mqtt-client.test.js
//
// RobustMqttClient (bot/mqtt/mqttClient.js): connect, auto-reconnect with
// backoff, offline publish queue + flush, message deduplication, topic
// helpers, health(), close(). A fake mqtt implementation is injected — no
// broker and no network is needed. Timers are kept tiny (base 10ms) so
// reconnect tests finish fast.
const { test } = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");

const { installStubs } = require("../helpers/stub-deps");
installStubs();

const { RobustMqttClient } = require("../../bot/mqtt/mqttClient");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs = 2000) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = fn();
		if (value)
			return value;
		if (Date.now() > deadline)
			throw new Error("waitFor timed out");
		await sleep(5);
	}
}

class FakeMqttClient extends EventEmitter {
	constructor() {
		super();
		this.connected = false;
		this.published = [];
		this.subscribed = [];
		this.ended = false;
	}
	publish(topic, payload, opts, cb) {
		this.published.push({ topic, payload: payload.toString() });
		if (typeof cb === "function")
			cb(null);
	}
	subscribe(topic, opts, cb) {
		this.subscribed.push(topic);
		if (typeof cb === "function")
			cb(null);
	}
	unsubscribe(topic, cb) {
		if (typeof cb === "function")
			cb(null);
	}
	end(force, cb) {
		this.ended = true;
		this.connected = false;
		if (typeof cb === "function")
			cb();
	}
}

class FakeMqttImpl {
	constructor() {
		this.clients = [];
		this.connectCalls = 0;
	}
	connect(url, opts) {
		this.connectCalls += 1;
		const client = new FakeMqttClient();
		this.clients.push(client);
		return client;
	}
}

function makeClient(fake, extra = {}) {
	return new RobustMqttClient({
		url: "mqtt://fake-broker:1883",
		mqttImpl: fake,
		logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
		baseReconnectMs: 10,
		maxBackoffMs: 20,
		jitterMs: 0,
		...extra
	});
}

function fireConnect(fakeClient) {
	fakeClient.connected = true;
	fakeClient.emit("connect");
}

test("connect() resolves and health() reports connected", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake);
	try {
		const promise = client.connect();
		fireConnect(fake.clients[0]);
		await promise;
		assert.equal(client.connected, true);
		assert.equal(client.state, "connected");
		const health = client.health();
		assert.equal(health.connected, true);
		assert.equal(health.state, "connected");
		assert.equal(health.reconnectCount, 0);
		assert.equal(health.lastError, null);
		assert.equal(typeof health.uptimeMs, "number");
		assert.equal(health.url, "mqtt://fake-broker:1883");
	} finally {
		await client.close();
	}
});

test("close event schedules a reconnect with backoff and the client recovers", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake);
	try {
		const promise = client.connect();
		fireConnect(fake.clients[0]);
		await promise;
		const reconnected = new Promise((resolve) => client.once("reconnect", resolve));
		fake.clients[0].connected = false;
		fake.clients[0].emit("close");
		const info = await reconnected;
		assert.equal(info.attempt, 1);
		assert.ok(info.delay >= 10 && info.delay <= 20, `delay ${info.delay} in [10,20]`);
		const next = await waitFor(() => fake.clients[1]);
		fireConnect(next);
		await waitFor(() => client.connected);
		assert.equal(client.health().reconnectCount, 1);
		assert.equal(fake.connectCalls, 2);
	} finally {
		await client.close();
	}
});

test("publish while offline queues and flushes in order on reconnect", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake);
	try {
		const queued = await client.publish("goatbot/test/health", { ok: true });
		assert.equal(queued.queued, true);
		assert.equal(client.health().queueLength, 1);
		const promise = client.connect();
		fireConnect(fake.clients[0]);
		await promise;
		await waitFor(() => fake.clients[0].published.length === 1);
		assert.equal(fake.clients[0].published[0].topic, "goatbot/test/health");
		assert.equal(client.health().queueLength, 0);
		assert.equal(client.health().messagesPublished, 1);
	} finally {
		await client.close();
	}
});

test("duplicate messages (same packet messageId) reach the handler once", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake);
	try {
		const seen = [];
		const promise = client.connect();
		fireConnect(fake.clients[0]);
		await promise;
		await client.subscribe("goatbot/test/control", (topic, payload) => seen.push(payload.toString()));
		const packet = { messageId: 42 };
		fake.clients[0].emit("message", "goatbot/test/control", Buffer.from("ping"), packet);
		fake.clients[0].emit("message", "goatbot/test/control", Buffer.from("ping"), packet);
		fake.clients[0].emit("message", "goatbot/test/control", Buffer.from("status"), { messageId: 43 });
		assert.equal(seen.length, 2);
		assert.deepEqual(seen, ["ping", "status"]);
		assert.equal(client.health().duplicatesSkipped, 1);
		assert.equal(client.health().messagesReceived, 3);
	} finally {
		await client.close();
	}
});

test("topic() joins segments and strips duplicate slashes", () => {
	assert.equal(RobustMqttClient.topic("goatbot", "123", "health"), "goatbot/123/health");
	assert.equal(RobustMqttClient.topic("/goatbot/", "/123/", "health/"), "goatbot/123/health");
	assert.equal(RobustMqttClient.topic("goatbot", "", "health"), "goatbot/health");
	assert.equal(RobustMqttClient.topic("a"), "a");
});

test("max reconnect attempts pauses, then resumes after the pause", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake, { maxReconnectAttempts: 1, pauseAfterMaxMs: 60 });
	try {
		const promise = client.connect();
		fireConnect(fake.clients[0]);
		await promise;
		// First close: attempt 1 (allowed) -> a reconnect is scheduled.
		fake.clients[0].connected = false;
		fake.clients[0].emit("close");
		const second = await waitFor(() => fake.clients[1]);
		// Second close BEFORE the reconnect succeeds: attempt 2 > max 1
		// (consecutive failures only reset on a successful connect) -> paused.
		second.emit("close");
		await waitFor(() => client.state === "paused");
		assert.equal(client.health().state, "paused");
		// After the pause the client retries on its own.
		const third = await waitFor(() => fake.clients[2], 3000);
		fireConnect(third);
		await waitFor(() => client.connected);
		assert.equal(fake.connectCalls, 3);
	} finally {
		await client.close();
	}
});

test("close() is idempotent and stops reconnect timers", async () => {
	const fake = new FakeMqttImpl();
	const client = makeClient(fake);
	const promise = client.connect();
	fireConnect(fake.clients[0]);
	await promise;
	await client.close();
	await client.close();
	assert.equal(client.state, "closed");
	assert.equal(client.connected, false);
	await assert.rejects(client.connect(), /closed/);
});
