"use strict";
// page-bot/tests/graph.test.js — GraphClient URL building, payloads, error
// wrapping, and retry behavior, against a stubbed fetch (no live API).
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { GraphClient, DEFAULT_API_VERSION } = require("../graph.js");
const { GraphApiError } = require("../errors.js");

function okResponse(data, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: () => null },
		json: async () => data
	};
}

function errorResponse(status, code, message) {
	return {
		ok: false,
		status,
		headers: { get: () => null },
		json: async () => ({ error: { message, code, error_subcode: 99, type: "OAuthException" } })
	};
}

function clientWith(fetchImpl, extra = {}) {
	return new GraphClient({
		pageAccessToken: "TOKEN",
		fetchImpl,
		retryDelayMs: 1,
		...extra
	});
}

test("request builds the versioned URL with the access token and query", async () => {
	let seenUrl;
	let seenInit;
	const client = clientWith(async (url, init) => {
		seenUrl = url;
		seenInit = init;
		return okResponse({ id: "123", name: "Test Page" });
	});
	const res = await client.getPageInfo();
	assert.equal(res.id, "123");
	const url = new URL(seenUrl);
	assert.equal(url.origin + url.pathname, `https://graph.facebook.com/${DEFAULT_API_VERSION}/me`);
	assert.equal(url.searchParams.get("access_token"), "TOKEN");
	assert.equal(url.searchParams.get("fields"), "id,name");
	assert.equal(seenInit.method, "GET");
});

test("getProfile requests the PSID node with profile fields", async () => {
	let seenUrl;
	const client = clientWith(async (url) => {
		seenUrl = url;
		return okResponse({ name: "A" });
	});
	await client.getProfile("987654321");
	const url = new URL(seenUrl);
	assert.equal(url.pathname, `/${DEFAULT_API_VERSION}/987654321`);
	assert.match(url.searchParams.get("fields"), /first_name/);
});

test("sendMessage POSTs JSON with the right content type", async () => {
	let seenInit;
	const client = clientWith(async (url, init) => {
		seenInit = init;
		return okResponse({ message_id: "m_1" });
	});
	const res = await client.sendMessage({ recipient: { id: "1" }, message: { text: "hi" } });
	assert.equal(res.message_id, "m_1");
	assert.equal(seenInit.method, "POST");
	assert.equal(seenInit.headers["Content-Type"], "application/json");
	assert.deepEqual(JSON.parse(seenInit.body), { recipient: { id: "1" }, message: { text: "hi" } });
});

test("senderAction sends the action payload", async () => {
	let seenBody;
	const client = clientWith(async (url, init) => {
		seenBody = JSON.parse(init.body);
		return okResponse({});
	});
	await client.senderAction("555", "mark_seen");
	assert.deepEqual(seenBody, { recipient: { id: "555" }, sender_action: "mark_seen" });
});

test("react POSTs the reaction name to the message reactions edge", async () => {
	let seenUrl;
	let seenBody;
	const client = clientWith(async (url, init) => {
		seenUrl = url;
		seenBody = JSON.parse(init.body);
		return okResponse({});
	});
	await client.react("m_abc", "love");
	const url = new URL(seenUrl);
	assert.equal(url.pathname, `/${DEFAULT_API_VERSION}/m_abc/reactions`);
	assert.deepEqual(seenBody, { reaction: "love" });
});

test("unreact DELETEs the message reactions edge", async () => {
	let seenInit;
	const client = clientWith(async (url, init) => {
		seenInit = init;
		return okResponse({});
	});
	await client.unreact("m_abc");
	assert.equal(seenInit.method, "DELETE");
});

test("sendMessageWithFile builds a multipart form with recipient/message/filedata", async () => {
	let seenForm;
	const client = clientWith(async (url, init) => {
		seenForm = init.body;
		return okResponse({ message_id: "m_9" });
	});
	const buffer = Buffer.from("fake-image-bytes");
	await client.sendMessageWithFile({
		recipientId: "777",
		message: { attachment: { type: "image", payload: {} } },
		fileBuffer: buffer,
		filename: "pic.png",
		mimeType: "image/png"
	});
	assert.ok(seenForm instanceof FormData);
	assert.deepEqual(JSON.parse(seenForm.get("recipient")), { id: "777" });
	assert.deepEqual(JSON.parse(seenForm.get("message")), { attachment: { type: "image", payload: {} } });
	const file = seenForm.get("filedata");
	assert.equal(file.name, "pic.png");
	assert.equal(file.type, "image/png");
	assert.equal(Buffer.from(await file.arrayBuffer()).toString(), "fake-image-bytes");
});

test("Graph error bodies become GraphApiError with code/subcode/status", async () => {
	const client = clientWith(async () => errorResponse(400, 100, "Invalid parameter"));
	await assert.rejects(
		() => client.getPageInfo(),
		(err) => {
			assert.ok(err instanceof GraphApiError);
			assert.equal(err.code, 100);
			assert.equal(err.subcode, 99);
			assert.equal(err.status, 400);
			assert.match(err.message, /Invalid parameter/);
			return true;
		}
	);
});

test("4xx errors are not retried", async () => {
	let calls = 0;
	const client = clientWith(async () => {
		calls++;
		return errorResponse(400, 100, "bad");
	});
	await assert.rejects(() => client.getPageInfo(), GraphApiError);
	assert.equal(calls, 1);
});

test("429 is retried and then succeeds", async () => {
	let calls = 0;
	const client = clientWith(async () => {
		calls++;
		if (calls === 1)
			return errorResponse(429, 4, "slow down");
		return okResponse({ ok: true });
	});
	const res = await client.getPageInfo();
	assert.deepEqual(res, { ok: true });
	assert.equal(calls, 2);
});

test("500s are retried up to maxRetries, then the error surfaces", async () => {
	let calls = 0;
	const client = clientWith(async () => {
		calls++;
		return errorResponse(500, 1, "boom");
	}, { maxRetries: 2 });
	await assert.rejects(() => client.getPageInfo(), GraphApiError);
	assert.equal(calls, 3);
});

test("network errors are retried and then succeed", async () => {
	let calls = 0;
	const client = clientWith(async () => {
		calls++;
		if (calls === 1)
			throw new Error("ECONNRESET");
		return okResponse({ ok: true });
	});
	const res = await client.getPageInfo();
	assert.deepEqual(res, { ok: true });
	assert.equal(calls, 2);
});

test("GraphClient requires a token and a fetch function", () => {
	assert.throws(() => new GraphClient({}), /pageAccessToken/);
	assert.throws(() => new GraphClient({ pageAccessToken: "x", fetchImpl: "nope" }), /fetchImpl/);
});
