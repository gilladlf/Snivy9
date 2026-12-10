"use strict";
// tests/unit/pastebin-catbox.test.js
//
// pastebin + catbox commands with a MOCKED axios — no live network.
// Both commands talk only to the self-hosted APIs on the same machine
// as the bot (pastebin :8081, catbox :8082); the base URL comes from
// config.json (`pastebin` / `catbox` sections) or the PASTEBIN_API_URL /
// CATBOX_API_URL env vars, defaulting to http://127.0.0.1:<port>.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers, axiosStub } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, resetState, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: false });

const pastebin = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "pastebin.js")));
const catbox = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "catbox.js")));

let msgCounter = 0;
function makeMessage() {
	const m = {
		sent: [],
		reply: async (form) => {
			const id = "m" + (++msgCounter);
			m.sent.push({ id, form });
			return { messageID: id };
		}
	};
	return m;
}

const savedEnv = {};
beforeEach(() => {
	resetState();
	for (const key of ["PASTEBIN_API_URL", "CATBOX_API_URL"]) {
		savedEnv[key] = process.env[key];
		delete process.env[key];
	}
	axiosStub.get = async () => { throw new Error("axios.get not stubbed for this call"); };
	axiosStub.post = async () => { throw new Error("axios.post not stubbed for this call"); };
});

afterEach(() => {
	for (const key of ["PASTEBIN_API_URL", "CATBOX_API_URL"]) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

test("pastebin + catbox module shape", () => {
	for (const [name, mod, alias, countDown] of [
		["pastebin", pastebin, "paste", 5],
		["catbox", catbox, "cb", 10]
	]) {
		assert.strictEqual(mod.config.name, name);
		assert.deepStrictEqual(mod.config.aliases, [alias], `${name} alias`);
		assert.strictEqual(mod.config.version, "1.0.0");
		assert.strictEqual(mod.config.author, "Ariyan");
		assert.strictEqual(mod.config.countDown, countDown);
		assert.strictEqual(mod.config.role, 0);
		assert.strictEqual(typeof mod.config.category, "string");
		assert.ok(mod.config.category.length > 0);
		assert.ok(mod.config.shortDescription.length > 0);
		assert.ok(mod.config.longDescription.length > 0);
		assert.ok(mod.config.guide && typeof mod.config.guide.en === "string" && mod.config.guide.en.length > 0);
		assert.strictEqual(typeof mod.onStart, "function");
	}
	assert.strictEqual(pastebin.config.category, "utility");
	assert.strictEqual(catbox.config.category, "image");
});

test("pastebin resolveApiUrl: defaults, env override, config wins", () => {
	const { resolveApiUrl, DEFAULT_PASTEBIN_API_URL } = pastebin._internal;
	assert.strictEqual(DEFAULT_PASTEBIN_API_URL, "http://127.0.0.1:8081");
	// No config section in the test globals -> default applies.
	delete global.GoatBot.config.pastebin;
	assert.strictEqual(resolveApiUrl(), DEFAULT_PASTEBIN_API_URL);
	process.env.PASTEBIN_API_URL = "https://paste.example.com/";
	assert.strictEqual(resolveApiUrl(), "https://paste.example.com", "trailing slash stripped");
	global.GoatBot.config.pastebin = { apiUrl: "http://10.0.0.5:8081" };
	assert.strictEqual(resolveApiUrl(), "http://10.0.0.5:8081", "config wins over env");
	global.GoatBot.config.pastebin = {};
});

test("catbox resolveApiUrl: defaults, env override, config wins", () => {
	const { resolveApiUrl, DEFAULT_CATBOX_API_URL } = catbox._internal;
	assert.strictEqual(DEFAULT_CATBOX_API_URL, "http://127.0.0.1:8082");
	delete global.GoatBot.config.catbox;
	assert.strictEqual(resolveApiUrl(), DEFAULT_CATBOX_API_URL);
	process.env.CATBOX_API_URL = "https://cat.example.com/";
	assert.strictEqual(resolveApiUrl(), "https://cat.example.com", "trailing slash stripped");
	global.GoatBot.config.catbox = { apiUrl: "http://10.0.0.5:8082" };
	assert.strictEqual(resolveApiUrl(), "http://10.0.0.5:8082", "config wins over env");
	global.GoatBot.config.catbox = {};
});

test("pastebin pure helpers: extractText / isHttpUrl", () => {
	const { extractText } = pastebin._internal;
	assert.strictEqual(extractText(["hello", "world"], {}), "hello world");
	assert.strictEqual(extractText([], { messageReply: { body: "  replied text  " } }), "replied text");
	assert.strictEqual(extractText(["args", "win"], { messageReply: { body: "reply loses" } }), "args win");
	assert.strictEqual(extractText([], {}), "");
	assert.strictEqual(extractText([], { messageReply: {} }), "");
	assert.strictEqual(extractText([], { messageReply: { body: "   " } }), "");
	const { isHttpUrl } = catbox._internal;
	assert.ok(isHttpUrl("https://example.com/a.jpg") && isHttpUrl("http://x/y.png"));
	assert.ok(!isHttpUrl("ftp://x/y") && !isHttpUrl("hello") && !isHttpUrl(""));
});

test("catbox pure helper: extractUrl", () => {
	const { extractUrl } = catbox._internal;
	const att = { url: "https://cdn.example.com/pic.jpg" };
	assert.strictEqual(extractUrl([], { messageReply: { attachments: [att] } }), "https://cdn.example.com/pic.jpg");
	assert.strictEqual(extractUrl(["https://example.com/a.jpg"], { messageReply: { attachments: [att] } }), "https://cdn.example.com/pic.jpg", "attachment wins over arg");
	assert.strictEqual(extractUrl(["https://example.com/a.jpg"], {}), "https://example.com/a.jpg");
	assert.strictEqual(extractUrl(["not-a-url"], {}), "");
	assert.strictEqual(extractUrl([], {}), "");
	assert.strictEqual(extractUrl([], { messageReply: { attachments: [] } }), "");
	assert.strictEqual(extractUrl([], { messageReply: { attachments: [{}] } }), "");
});

test("pastebin mocked flow: posts text, replies with the URL", async () => {
	const postCalls = [];
	axiosStub.post = async (url, body) => {
		postCalls.push({ url, body });
		assert.strictEqual(url, "http://127.0.0.1:8081/v1/paste", "posts to the local Pastebin API");
		assert.deepStrictEqual(body, { text: "hello world" });
		return { data: { id: "abc123", url: "http://127.0.0.1:8081/p/abc123" } };
	};
	const msg = makeMessage();
	await pastebin.onStart({ args: ["hello", "world"], event: { senderID: "1001" }, message: msg });
	assert.strictEqual(postCalls.length, 1);
	assert.strictEqual(msg.sent.length, 1);
	assert.ok(String(msg.sent[0].form).includes("http://127.0.0.1:8081/p/abc123"), "reply carries the paste URL");
	assert.match(String(msg.sent[0].form), /Paste created/);
});

test("pastebin uses the replied-to message's text", async () => {
	const postCalls = [];
	axiosStub.post = async (url, body) => {
		postCalls.push(body);
		return { data: { id: "r1", url: "http://127.0.0.1:8081/p/r1" } };
	};
	const msg = makeMessage();
	await pastebin.onStart({
		args: [],
		event: { senderID: "1001", messageReply: { body: "text from the quoted message" } },
		message: msg
	});
	assert.strictEqual(postCalls.length, 1);
	assert.strictEqual(postCalls[0].text, "text from the quoted message");
	assert.ok(String(msg.sent[0].form).includes("http://127.0.0.1:8081/p/r1"));
});

test("pastebin usage reply when no text given", async () => {
	const msg = makeMessage();
	await pastebin.onStart({ args: [], event: { senderID: "1001" }, message: msg });
	assert.strictEqual(msg.sent.length, 1);
	assert.match(String(msg.sent[0].form), /Usage/);
	assert.match(String(msg.sent[0].form), /pastebin/);
});

test("pastebin API error -> failure reply, no crash", async () => {
	axiosStub.post = async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:8081"); };
	const msg = makeMessage();
	await pastebin.onStart({ args: ["some", "text"], event: { senderID: "1001" }, message: msg });
	assert.strictEqual(msg.sent.length, 1);
	assert.match(String(msg.sent[0].form), /Couldn't create the paste/);
	// A 201 without a URL is also a failure, not a crash.
	axiosStub.post = async () => ({ data: { id: "x" } });
	const msg2 = makeMessage();
	await pastebin.onStart({ args: ["some", "text"], event: { senderID: "1001" }, message: msg2 });
	assert.strictEqual(msg2.sent.length, 1);
	assert.match(String(msg2.sent[0].form), /Couldn't create the paste/);
});

test("catbox mocked flow: replied-to attachment uploaded via /v1/upload-url", async () => {
	const postCalls = [];
	axiosStub.post = async (url, body) => {
		postCalls.push({ url, body });
		assert.strictEqual(url, "http://127.0.0.1:8082/v1/upload-url", "uploads via the local Catbox API");
		assert.deepStrictEqual(body, { url: "https://cdn.example.com/pic.jpg" });
		return { data: { url: "https://files.catbox.moe/abc123.jpg" } };
	};
	const msg = makeMessage();
	await catbox.onStart({
		args: [],
		event: { senderID: "1001", messageReply: { attachments: [{ url: "https://cdn.example.com/pic.jpg", type: "photo" }] } },
		message: msg
	});
	assert.strictEqual(postCalls.length, 1);
	assert.strictEqual(msg.sent.length, 1);
	assert.ok(String(msg.sent[0].form).includes("https://files.catbox.moe/abc123.jpg"), "reply carries the Catbox URL");
	assert.match(String(msg.sent[0].form), /Uploaded/);
});

test("catbox with a direct URL arg", async () => {
	const postCalls = [];
	axiosStub.post = async (url, body) => {
		postCalls.push({ url, body });
		return { data: { url: "https://files.catbox.moe/def456.png" } };
	};
	const msg = makeMessage();
	await catbox.onStart({ args: ["https://example.com/image.jpg"], event: { senderID: "1001" }, message: msg });
	assert.strictEqual(postCalls.length, 1);
	assert.deepStrictEqual(postCalls[0].body, { url: "https://example.com/image.jpg" });
	assert.ok(String(msg.sent[0].form).includes("https://files.catbox.moe/def456.png"));
});

test("catbox usage reply when nothing to upload", async () => {
	const msg = makeMessage();
	await catbox.onStart({ args: [], event: { senderID: "1001" }, message: msg });
	assert.strictEqual(msg.sent.length, 1);
	assert.match(String(msg.sent[0].form), /Usage/);
	assert.match(String(msg.sent[0].form), /catbox/);
	const msg2 = makeMessage();
	await catbox.onStart({ args: ["not-a-url"], event: { senderID: "1001" }, message: msg2 });
	assert.strictEqual(msg2.sent.length, 1);
	assert.match(String(msg2.sent[0].form), /Usage/);
});

test("catbox API error -> failure reply, no crash", async () => {
	axiosStub.post = async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:8082"); };
	const msg = makeMessage();
	await catbox.onStart({
		args: [],
		event: { senderID: "1001", messageReply: { attachments: [{ url: "https://cdn.example.com/pic.jpg" }] } },
		message: msg
	});
	assert.strictEqual(msg.sent.length, 1);
	assert.match(String(msg.sent[0].form), /Couldn't upload to Catbox/);
	// A 200 without a URL is also a failure, not a crash.
	axiosStub.post = async () => ({ data: {} });
	const msg2 = makeMessage();
	await catbox.onStart({ args: ["https://example.com/image.jpg"], event: { senderID: "1001" }, message: msg2 });
	assert.strictEqual(msg2.sent.length, 1);
	assert.match(String(msg2.sent[0].form), /Couldn't upload to Catbox/);
});
