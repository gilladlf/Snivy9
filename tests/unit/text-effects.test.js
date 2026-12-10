"use strict";
// tests/unit/text-effects.test.js
//
// Messenger message effects on the bare-prefix reply
// (Ariyan/src/utils/textEffects.js + Mercury/MQTT send paths):
// - the effect ID table (fca-nx) and name resolution,
// - the Mercury form field `text_effect_id` on the REAL send path
//   (Ariyan/src/apis/sendMessage.js),
// - the MQTT label-46 fields `text_effect_id` + `text_effect_ids` on the
//   REAL fallback path (Ariyan/src/apis/sendMessageMqtt.js).
//
// No network: defaultFuncs.post is a mock that records calls, and the MQTT
// client is a fake EventEmitter that ACKs locally.
//
// NOT covered here (needs a live run): whether Facebook actually renders
// the effect, and the fire/confetti ID conflict (fca-nx says fire = "3",
// neokex-fca's README says fire = 4). See README-RUN.md "Message effects
// (bare-prefix reply)" for the live-test checklist.
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { EventEmitter } = require("node:events");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { ROOT } = require("../helpers/globals");

const textEffects = require(path.join(ROOT, "Ariyan", "src", "utils", "textEffects.js"));
const { TEXT_EFFECTS, TEXT_EFFECT_NAMES, toTextEffectId, getTextEffectId, getTextEffectIds, pickRandomTextEffect } = textEffects;
const SimpleCache = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "utils", "cache.js")));
const sendMessageFactory = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "sendMessage.js")));
const sendMessageMqttFactory = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "sendMessageMqtt.js")));

// ---------------------------------------------------------------------------
// ID table + resolvers (pure unit tests)
// ---------------------------------------------------------------------------

test("TEXT_EFFECTS table: all 5 canonical effects map to the fca-nx IDs", () => {
	assert.strictEqual(TEXT_EFFECTS.love, "1");
	assert.strictEqual(TEXT_EFFECTS.gift, "2");
	assert.strictEqual(TEXT_EFFECTS.fire, "3");
	assert.strictEqual(TEXT_EFFECTS.confetti, "4");
	assert.strictEqual(TEXT_EFFECTS.sparkles, "5");
	// NOTE: neokex-fca's README says fire id = 4 — unresolved conflict,
	// adjudicated only by a live visual test. This test pins the fca-nx
	// table the implementation ships with; if the live test flips it,
	// update the table AND this test together.
});

test("TEXT_EFFECTS aliases resolve to the same IDs", () => {
	assert.strictEqual(TEXT_EFFECTS.hearts, "1");
	assert.strictEqual(TEXT_EFFECTS.heart, "1");
	assert.strictEqual(TEXT_EFFECTS.present, "2");
	assert.strictEqual(TEXT_EFFECTS.giftbox, "2");
	assert.strictEqual(TEXT_EFFECTS.flame, "3");
	assert.strictEqual(TEXT_EFFECTS.hot, "3");
	assert.strictEqual(TEXT_EFFECTS.party, "4");
	assert.strictEqual(TEXT_EFFECTS.celebration, "4");
	assert.strictEqual(TEXT_EFFECTS.sparkle, "5");
	assert.strictEqual(TEXT_EFFECTS.star, "5");
	assert.strictEqual(TEXT_EFFECTS.magic, "5");
});

test("TEXT_EFFECT_NAMES lists exactly the 5 canonical names", () => {
	assert.deepStrictEqual(TEXT_EFFECT_NAMES, ["love", "gift", "fire", "confetti", "sparkles"]);
});

test("toTextEffectId: names, aliases, numbers, pass-through, null/empty", () => {
	assert.strictEqual(toTextEffectId("fire"), "3");
	assert.strictEqual(toTextEffectId("FIRE"), "3", "case-insensitive");
	assert.strictEqual(toTextEffectId("  flame "), "3", "trimmed");
	assert.strictEqual(toTextEffectId("hearts"), "1");
	assert.strictEqual(toTextEffectId(3), "3", "numeric input is stringified");
	assert.strictEqual(toTextEffectId(5), "5");
	assert.strictEqual(toTextEffectId("7"), "7", "unknown names pass through verbatim");
	assert.strictEqual(toTextEffectId("shock"), "shock", "unknown effect name passes through (no Shock ID is known)");
	assert.strictEqual(toTextEffectId(null), null);
	assert.strictEqual(toTextEffectId(undefined), null);
	assert.strictEqual(toTextEffectId(""), null);
	assert.strictEqual(toTextEffectId("   "), null);
	assert.strictEqual(toTextEffectId({}), null, "non-string, non-number input");
	assert.strictEqual(toTextEffectId(NaN), null);
});

test("getTextEffectId checks effect props in order", () => {
	assert.strictEqual(getTextEffectId({ effect: "fire" }), "3");
	assert.strictEqual(getTextEffectId({ textEffect: "gift" }), "2");
	assert.strictEqual(getTextEffectId({ text_effect: "love" }), "1");
	assert.strictEqual(getTextEffectId({ effect_id: "confetti" }), "4");
	assert.strictEqual(getTextEffectId({ text_effect_id: "sparkles" }), "5");
	assert.strictEqual(getTextEffectId({ effectName: "fire" }), "3");
	// First matching prop wins.
	assert.strictEqual(getTextEffectId({ effect: "fire", textEffect: "gift" }), "3");
	assert.strictEqual(getTextEffectId({ textEffect: "gift", effectName: "fire" }), "2");
	// Null-valued props are skipped, not treated as an effect.
	assert.strictEqual(getTextEffectId({ effect: null, textEffect: "love" }), "1");
	assert.strictEqual(getTextEffectId({ body: "hello" }), null);
	assert.strictEqual(getTextEffectId("fire"), null, "non-object message");
	assert.strictEqual(getTextEffectId(null), null);
});

test("getTextEffectIds: array form + single fallback", () => {
	assert.deepStrictEqual(getTextEffectIds({ text_effect_ids: ["fire", "love"] }), ["3", "1"]);
	assert.deepStrictEqual(getTextEffectIds({ text_effect_ids: ["3", 5] }), ["3", "5"]);
	assert.deepStrictEqual(getTextEffectIds({ effect: "gift" }), ["2"], "single effect falls back into the array");
	assert.deepStrictEqual(getTextEffectIds({ text_effect_ids: [] , effect: "fire" }), ["3"]);
	assert.deepStrictEqual(getTextEffectIds({ body: "hello" }), []);
	assert.deepStrictEqual(getTextEffectIds(null), []);
});

test("pickRandomTextEffect returns only canonical names and covers all 5", () => {
	const seen = new Set();
	for (let i = 0; i < 500; i++) {
		const pick = pickRandomTextEffect();
		assert.ok(TEXT_EFFECT_NAMES.includes(pick), `pick ${pick} must be canonical`);
		seen.add(pick);
	}
	assert.strictEqual(seen.size, 5, "500 picks must cover all 5 effects (P(miss) ~ 5*(4/5)^500)");
});

// ---------------------------------------------------------------------------
// Mercury path: the REAL sendMessage factory with a mocked post
// ---------------------------------------------------------------------------

function makeCtx() {
	return {
		userID: "999",
		clientID: "test-client",
		jar: {},
		cache: new SimpleCache(),
		globalOptions: { simulateTyping: false },
		validator: {
			isValidMessage: () => true,
			validateIDArray: () => true,
			isValidThreadID: () => true
		}
	};
}

// A successful Mercury send: parseAndCheckLogin passes a clean 200 body
// through, and sendContent reduces payload.actions into the message info.
const mercurySuccess = async () => ({
	statusCode: 200,
	body: { payload: { actions: [{ thread_fbid: "777", message_id: "mid.1", timestamp: 123 }] } }
});

function makeMercuryHarness() {
	const calls = { post: [] };
	const defaultFuncs = {
		post: async (...args) => {
			calls.post.push(args);
			return mercurySuccess();
		},
		postFormData: async () => ({ statusCode: 200, body: {} }),
		get: async () => ({ statusCode: 200, body: {} })
	};
	const api = {
		getThreadInfo: async (id) => ({ threadID: String(id), isGroup: true }),
		sendTypingIndicator: async () => {}
	};
	const ctx = makeCtx();
	const sendMessage = sendMessageFactory(defaultFuncs, api, ctx);
	return { sendMessage, calls };
}

test("Mercury: send {body, effect:'fire'} posts text_effect_id '3' on the same request", async () => {
	const { sendMessage, calls } = makeMercuryHarness();
	const result = await sendMessage({ body: "hi", effect: "fire" }, "777");
	assert.strictEqual(result.messageID, "mid.1");
	assert.strictEqual(calls.post.length, 1, "one Mercury POST — the effect adds no extra round-trip");
	const [url, , form] = calls.post[0];
	assert.strictEqual(url, "https://www.facebook.com/messaging/send/");
	assert.strictEqual(form.text_effect_id, "3");
	assert.strictEqual(form.body, "hi");
});

test("Mercury: effect prop is accepted (no 'Dissallowed props') and alias names resolve", async () => {
	const { sendMessage, calls } = makeMercuryHarness();
	await sendMessage({ body: "hi", effect: "flame" }, "777");
	assert.strictEqual(calls.post[0][2].text_effect_id, "3", "alias 'flame' resolves to fire's ID");
	await sendMessage({ body: "hi", textEffect: "sparkles" }, "777");
	assert.strictEqual(calls.post[1][2].text_effect_id, "5");
});

test("Mercury: send without an effect posts no text_effect_id field", async () => {
	const { sendMessage, calls } = makeMercuryHarness();
	await sendMessage({ body: "plain" }, "777");
	assert.strictEqual(calls.post.length, 1);
	assert.ok(!("text_effect_id" in calls.post[0][2]), "no effect requested, no field sent");
});

// ---------------------------------------------------------------------------
// MQTT path: the REAL sendMessageMqtt factory with a fake mqttClient
// ---------------------------------------------------------------------------

// Fake MQTT client: captures /ls_req publishes and ACKs them locally with a
// matching request_id, so publishWithAck resolves without any network.
function makeFakeMqttClient() {
	const client = new EventEmitter();
	client.published = [];
	client.publish = (topic, content, _opts, cb) => {
		client.published.push({ topic, content });
		const parsed = JSON.parse(content);
		const ack = JSON.stringify({ request_id: parsed.request_id, payload: JSON.stringify({}) });
		setImmediate(() => client.emit("message", "/ls_resp", Buffer.from(ack)));
		if (typeof cb === "function") cb(null);
	};
	return client;
}

function makeMqttHarness() {
	const mqttClient = makeFakeMqttClient();
	const defaultFuncs = {
		post: async () => { throw new Error("MQTT path must not HTTP-post"); },
		postFormData: async () => ({ statusCode: 200, body: {} }),
		get: async () => ({ statusCode: 200, body: {} })
	};
	const ctx = makeCtx();
	ctx.wsReqNumber = 0;
	ctx.mqttClient = mqttClient;
	const sendMessageMqtt = sendMessageMqttFactory(defaultFuncs, {}, ctx);
	return { sendMessageMqtt, mqttClient };
}

function label46Payload(mqttClient) {
	assert.strictEqual(mqttClient.published.length, 1, "exactly one /ls_req publish");
	assert.strictEqual(mqttClient.published[0].topic, "/ls_req");
	const form = JSON.parse(mqttClient.published[0].content);
	const payload = JSON.parse(form.payload);
	const task46 = payload.tasks.find((t) => t.label === "46");
	assert.ok(task46, "label-46 send task must be present");
	return JSON.parse(task46.payload);
}

test("MQTT: send {body, effect:'fire'} sets BOTH text_effect_id and text_effect_ids", async () => {
	const { sendMessageMqtt, mqttClient } = makeMqttHarness();
	await sendMessageMqtt({ body: "hi", effect: "fire" }, "888");
	const taskPayload = label46Payload(mqttClient);
	assert.strictEqual(taskPayload.text_effect_id, "3");
	assert.deepStrictEqual(taskPayload.text_effect_ids, ["3"]);
	assert.strictEqual(taskPayload.text, "hi");
});

test("MQTT: send without an effect sets neither effect field", async () => {
	const { sendMessageMqtt, mqttClient } = makeMqttHarness();
	await sendMessageMqtt({ body: "plain" }, "888");
	const taskPayload = label46Payload(mqttClient);
	assert.ok(!("text_effect_id" in taskPayload));
	assert.ok(!("text_effect_ids" in taskPayload));
});
