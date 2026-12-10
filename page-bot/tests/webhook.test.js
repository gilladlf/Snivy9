"use strict";
// page-bot/tests/webhook.test.js — signature verification, the Meta
// verification handshake, and end-to-end POST handling against a real
// server on an ephemeral port (no live Meta API).
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { createWebhookServer, verifySignature, verifyChallenge } = require("../webhook.js");

const VERIFY_TOKEN = "verify-me";
const APP_SECRET = "app-secret-123";

function sign(body, secret = APP_SECRET) {
	return `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
}

function pagePayload(messaging) {
	return JSON.stringify({
		object: "page",
		entry: [{ id: "111222333", time: 1700000000000, messaging }]
	});
}

function messageMessaging(overrides = {}) {
	return {
		sender: { id: "444555666" },
		recipient: { id: "111222333" },
		timestamp: 1700000000000,
		message: { mid: "m_1", text: "-ping", ...overrides }
	};
}

async function waitFor(fn, timeoutMs = 1000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (fn())
			return true;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return fn();
}

test("verifySignature accepts a correct HMAC and rejects everything else", () => {
	const body = Buffer.from('{"object":"page"}');
	assert.equal(verifySignature(body, sign(body), APP_SECRET), true);
	assert.equal(verifySignature(body, sign(body, "wrong-secret"), APP_SECRET), false);
	assert.equal(verifySignature(body, "sha256=deadbeef", APP_SECRET), false);
	assert.equal(verifySignature(body, "sha256=", APP_SECRET), false);
	assert.equal(verifySignature(body, undefined, APP_SECRET), false);
	assert.equal(verifySignature(body, null, APP_SECRET), false);
	assert.equal(verifySignature(body, sign(Buffer.from("other")), APP_SECRET), false);
});

test("verifyChallenge returns the challenge only on an exact match", () => {
	const good = { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "CHALLENGE" };
	assert.equal(verifyChallenge(good, VERIFY_TOKEN), "CHALLENGE");
	assert.equal(verifyChallenge({ ...good, "hub.verify_token": "nope" }, VERIFY_TOKEN), null);
	assert.equal(verifyChallenge({ ...good, "hub.mode": "unsubscribe" }, VERIFY_TOKEN), null);
	assert.equal(verifyChallenge({ "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN }, VERIFY_TOKEN), null);
	assert.equal(verifyChallenge(null, VERIFY_TOKEN), null);
});

test("createWebhookServer requires its secrets and a dispatch function", () => {
	assert.throws(() => createWebhookServer({ appSecret: "x", dispatch: () => {} }), /verifyToken/);
	assert.throws(() => createWebhookServer({ verifyToken: "x", dispatch: () => {} }), /appSecret/);
	assert.throws(() => createWebhookServer({ verifyToken: "x", appSecret: "y" }), /dispatch/);
});

test("live server: verification handshake, health, and 404s", async (t) => {
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: () => {}
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const ok = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=HELLO`);
	assert.equal(ok.status, 200);
	assert.equal(await ok.text(), "HELLO");

	const bad = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=HELLO`);
	assert.equal(bad.status, 403);

	const health = await fetch(`${base}/health`);
	assert.equal(health.status, 200);
	assert.deepEqual(await health.json(), { status: "ok", transport: "page" });

	const missing = await fetch(`${base}/nope`);
	assert.equal(missing.status, 404);
});

test("live server: valid signed POST dispatches the mapped event", async (t) => {
	const dispatched = [];
	const pageIds = [];
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: async (event) => { dispatched.push(event); },
		onPageId: (id) => { pageIds.push(id); },
		getStatus: () => ({ pageId: "111222333", commands: 322 })
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const body = pagePayload([messageMessaging()]);
	const res = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body) },
		body
	});
	assert.equal(res.status, 200);
	assert.equal(await res.text(), "EVENT_RECEIVED");
	assert.equal(await waitFor(() => dispatched.length === 1), true);
	assert.equal(dispatched[0].type, "message");
	assert.equal(dispatched[0].body, "-ping");
	assert.equal(dispatched[0].threadID, "444555666");
	assert.deepEqual(pageIds, ["111222333"]);

	const health = await fetch(`${base}/health`);
	assert.deepEqual(await health.json(), {
		status: "ok",
		transport: "page",
		pageId: "111222333",
		commands: 322
	});
});

test("live server: duplicate deliveries are dispatched once", async (t) => {
	const dispatched = [];
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: async (event) => { dispatched.push(event); }
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const body = pagePayload([messageMessaging()]);
	const post = () => fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body) },
		body
	});
	assert.equal((await post()).status, 200);
	assert.equal((await post()).status, 200); // Meta retry of the same event
	assert.equal(await waitFor(() => dispatched.length === 1), true);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(dispatched.length, 1);
});

test("live server: bad signature, wrong object, bad JSON, and oversized bodies", async (t) => {
	const dispatched = [];
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: async (event) => { dispatched.push(event); }
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const body = pagePayload([messageMessaging()]);

	const badSig = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body, "wrong") },
		body
	});
	assert.equal(badSig.status, 403);

	const noSig = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body
	});
	assert.equal(noSig.status, 403);

	const wrongObject = JSON.stringify({ object: "user", entry: [] });
	const wrong = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(wrongObject) },
		body: wrongObject
	});
	assert.equal(wrong.status, 404);

	const badJson = "{not json";
	const bad = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(badJson) },
		body: badJson
	});
	assert.equal(bad.status, 400);

	const big = "x".repeat(1024 * 1024 + 1);
	const bigRes = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(big) },
		body: big
	});
	assert.equal(bigRes.status, 413);

	assert.equal(dispatched.length, 0);
});

test("live server: echo and receipt events are acknowledged but not dispatched", async (t) => {
	const dispatched = [];
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: async (event) => { dispatched.push(event); }
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const body = pagePayload([
		messageMessaging({ is_echo: true, mid: "m_echo" }),
		{
			sender: { id: "444555666" },
			recipient: { id: "111222333" },
			timestamp: 1,
			delivery: { mids: ["m_1"], watermark: 1 }
		}
	]);
	const res = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body) },
		body
	});
	assert.equal(res.status, 200);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(dispatched.length, 0);
});

test("live server: a dispatch failure still returns 200 and is logged, not fatal", async (t) => {
	const errors = [];
	const server = createWebhookServer({
		verifyToken: VERIFY_TOKEN,
		appSecret: APP_SECRET,
		dispatch: async () => { throw new Error("boom"); },
		logger: { info: () => {}, warn: () => {}, error: (...args) => { errors.push(args); } }
	});
	await new Promise((resolve) => server.listen(0, resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;

	const body = pagePayload([messageMessaging()]);
	const res = await fetch(`${base}/webhook`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body) },
		body
	});
	assert.equal(res.status, 200);
	assert.equal(await waitFor(() => errors.length === 1), true);
});
