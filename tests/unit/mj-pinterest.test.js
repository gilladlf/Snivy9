"use strict";
// tests/unit/mj-pinterest.test.js
//
// mj + pinterest commands (ported from the IG bot) with a MOCKED axios —
// no live network. Re-created in the repo from the port agent's ad-hoc
// /tmp/port-loader-check.js.
//
// Correction vs that script: it asserted "pinterest declares no aliases"
// (written before the pin.js deletion); pinterest.js NOW declares the
// `pin` alias, and this file asserts that instead.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers, axiosStub } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, resetState, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: false });

const mj = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "mj.js")));
const pin = withUnrefedTimers(() => require(path.join(ROOT, "scripts", "cmds", "pinterest.js")));

// Record every streamFromURL call (global.utils stub is replaced per file).
const streamCalls = [];
global.utils.getStreamFromURL = async (url) => {
	streamCalls.push(url);
	return { path: "fake-stream.jpg", url };
};

let msgCounter = 0;
function makeMessage() {
	const m = {
		sent: [],
		reactions: [],
		unsent: [],
		reply: async (form) => {
			const id = "m" + (++msgCounter);
			m.sent.push({ id, form });
			return { messageID: id };
		},
		unsend: async (id) => { m.unsent.push(id); },
		reaction: async (emoji, messageID) => { m.reactions.push({ emoji, messageID }); }
	};
	return m;
}

const savedEnv = {};
beforeEach(() => {
	resetState();
	streamCalls.length = 0;
	for (const key of ["MJ_API_URL", "MJ_API_URL_FALLBACK", "MJ_API_KEY"]) {
		savedEnv[key] = process.env[key];
		delete process.env[key];
	}
	axiosStub.get = async () => { throw new Error("axios.get not stubbed for this call"); };
	axiosStub.post = async () => { throw new Error("axios.post not stubbed for this call"); };
});

afterEach(() => {
	for (const key of ["MJ_API_URL", "MJ_API_URL_FALLBACK", "MJ_API_KEY"]) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

test("mj + pinterest module shape", () => {
	for (const [name, mod] of [["mj", mj], ["pinterest", pin]]) {
		assert.strictEqual(mod.config.name, name);
		assert.strictEqual(typeof mod.config.category, "string");
		assert.ok(mod.config.category.length > 0);
		assert.strictEqual(mod.config.role, 0);
		assert.strictEqual(typeof mod.config.countDown, "number");
		assert.ok(mod.config.shortDescription.length > 0);
		assert.ok(mod.config.longDescription.length > 0);
		assert.ok(mod.config.guide && typeof mod.config.guide.en === "string" && mod.config.guide.en.length > 0);
		assert.strictEqual(typeof mod.onStart, "function");
		assert.strictEqual(typeof mod.onReply, "function");
	}
	assert.strictEqual(mj.config.countDown, 60, "mj countDown is 60 (IG cooldown)");
	assert.strictEqual(pin.config.countDown, 10, "pinterest countDown is 10 (IG cooldown)");
	assert.deepStrictEqual(pin.config.aliases, ["pin"], "pinterest keeps the `pin` alias (pin.js is deleted)");
});

test("mj pure helpers: isMjPick / isNijiFlag", () => {
	const { isMjPick, isNijiFlag } = mj._internal;
	assert.ok(isMjPick("U1") && isMjPick("u4") && isMjPick(" U3 "));
	assert.ok(!isMjPick("U5") && !isMjPick("U0") && !isMjPick("U1x") && !isMjPick(""));
	assert.ok(isNijiFlag("--niji") && isNijiFlag("—niji") && isNijiFlag("–niji") && isNijiFlag("--NIJI"));
	assert.ok(!isNijiFlag("--niji2") && !isNijiFlag("niji"));
});

test("mj resolveApiConfig: defaults, env overrides, config wins", () => {
	global.GoatBot.config.midjourney = {}; // no config section -> defaults apply
	const { resolveApiConfig, DEFAULT_MJ_API_URL, DEFAULT_MJ_API_URL_FALLBACK } = mj._internal;
	let cfg = resolveApiConfig();
	assert.strictEqual(cfg.apiUrl, DEFAULT_MJ_API_URL);
	assert.strictEqual(cfg.fallbackApiUrl, DEFAULT_MJ_API_URL_FALLBACK);
	assert.strictEqual(cfg.apiKey, "");
	process.env.MJ_API_URL = "https://custom.example.com/";
	process.env.MJ_API_KEY = "k-test";
	cfg = resolveApiConfig();
	assert.strictEqual(cfg.apiUrl, "https://custom.example.com", "trailing slash stripped");
	assert.strictEqual(cfg.apiKey, "k-test");
	assert.strictEqual(cfg.fallbackApiUrl, DEFAULT_MJ_API_URL_FALLBACK);
	process.env.MJ_API_URL = DEFAULT_MJ_API_URL_FALLBACK;
	cfg = resolveApiConfig();
	assert.strictEqual(cfg.fallbackApiUrl, null, "Railway primary => no fallback");
	global.GoatBot.config = { midjourney: { apiUrl: "https://cfg.example.com", apiKey: "k-cfg" } };
	delete process.env.MJ_API_URL;
	delete process.env.MJ_API_KEY;
	cfg = resolveApiConfig();
	assert.strictEqual(cfg.apiUrl, "https://cfg.example.com");
	assert.strictEqual(cfg.apiKey, "k-cfg");
	global.GoatBot.config = {};
});

test("pinterest pure helpers: parsePinResults / isPinPick", () => {
	const { parsePinResults, isPinPick, PAGE_SIZE, MAX_RESULTS, SESSION_TTL_MS } = pin._internal;
	assert.strictEqual(PAGE_SIZE, 6);
	assert.strictEqual(MAX_RESULTS, 200);
	assert.strictEqual(SESSION_TTL_MS, 600000, "10 min TTL");
	assert.ok(isPinPick("1") && isPinPick("next") && isPinPick("prev") && isPinPick("n") && isPinPick("back"));
	assert.ok(!isPinPick("hello") && !isPinPick("u1") && !isPinPick("1x"));
	const H = (h) => `https://i.pinimg.com/236x/${h}.jpg https://i.pinimg.com/474x/${h}.jpg https://i.pinimg.com/736x/${h}.jpg`;
	const html = `<html>${H("aa/bb/cc/1111111111111111")} ${H("dd/ee/ff/2222222222222222")}`
		+ ` <link href="https:\\/\\/i.pinimg.com\\/originals\\/00\\/11\\/22\\/cssasset3333333333333333.png">` // CSS asset, originals-only
		+ ` https://i.pinimg.com/60x60/33/44/55/thumb4444444444444444.jpg` // 60x60 thumb, no 236x
		+ ` ${H("66/77/88/5555555555555555")}</html>`;
	const parsed = parsePinResults(html);
	assert.strictEqual(parsed.length, 3, "finds 3 pins, drops CSS asset + 60x60 thumb");
	assert.ok(parsed[0].thumb.includes("/474x/") && parsed[0].full.includes("/736x/"));
	assert.ok(parsed[0].thumb.includes("1111111111111111") && parsed[2].thumb.includes("5555555555555555"),
		"keeps document order");
	assert.strictEqual(parsePinResults("").length, 0);
	assert.strictEqual(parsePinResults(null).length, 0);
});

function pinsHtml(count) {
	let out = "";
	const seg = (n) => n.toString(16).padStart(2, "0");
	for (let i = 0; i < count; i++) {
		const h = `${seg(i)}/${seg(i + 1)}/${seg(i + 2)}/${(i + 1).toString(16).padStart(16, "0")}`;
		out += ` https://i.pinimg.com/236x/${h}.jpg https://i.pinimg.com/474x/${h}.jpg https://i.pinimg.com/736x/${h}.jpg`;
	}
	return out;
}

test("pinterest mocked flow: search -> collage -> pick/next/expire", async () => {
	// 13 pins -> 3 pages (6/6/1).
	const html = pinsHtml(13);
	// A tiny valid JPEG (200x300 red, 640 bytes) for the thumbnail
	// downloads (collage input). Embedded base64 — sharp is stubbed
	// in tests, so it cannot be generated here.
	const thumbJpeg = Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAEsAMgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUI/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmwCO0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//2Q==", "base64");
	// Inject the REAL sharp (loaded by absolute path, bypassing the
	// module-name stub) so the collage actually builds in this test.
	pin._internal._setSharp(require(path.join(ROOT, "node_modules", "sharp", "dist", "index.cjs")));
	axiosStub.get = async (url) => {
		if (url.startsWith("https://i.pinimg.com/")) {
			return { data: thumbJpeg, headers: { "content-type": "image/jpeg" } };
		}
		assert.ok(url.startsWith("https://www.pinterest.com/search/pins/?q=cute%20cats&rs=typed"), "search URL + mobile query");
		return { data: html };
	};
	const msg = makeMessage();
	await pin.onStart({ args: ["cute", "cats"], message: msg, event: { senderID: "1001", threadID: "2001", messageID: "cmd1" }, commandName: "pinterest" });
	assert.strictEqual(msg.sent.length, 2, "processing + page messages");
	const pageMsg = msg.sent[1].form;
	assert.ok(pageMsg.attachment && pageMsg.attachment.path === "pinterest_collage.jpg", "page sends the collage");
	assert.ok(pageMsg.body.includes("page 1/3") && pageMsg.body.includes("13 images"));
	assert.deepStrictEqual(msg.unsent, [msg.sent[0].id], "processing message unsent");
	const gridID = msg.sent[1].id;
	const entry = global.GoatBot.onReply.get(gridID);
	assert.ok(entry && entry.commandName === "pinterest" && entry.author === "1001", "onReply armed on page message");
	assert.strictEqual(entry.results.length, 13);
	assert.strictEqual(entry.items.length, 6);

	// Pick #2.
	const msg2 = makeMessage();
	await pin.onReply({ event: { senderID: "1001", body: "2", messageReply: { messageID: gridID } }, message: msg2, Reply: entry, commandName: "pinterest" });
	assert.strictEqual(msg2.sent.length, 1);
	assert.ok(msg2.sent[0].form.attachment, "pick sends one attachment");
	assert.ok(streamCalls[streamCalls.length - 1].includes("/736x/"), "pick streamed the 736x full URL");

	// Wrong sender refused.
	const msg3 = makeMessage();
	await pin.onReply({ event: { senderID: "9999", body: "2", messageReply: { messageID: gridID } }, message: msg3, Reply: entry, commandName: "pinterest" });
	assert.strictEqual(msg3.sent.length, 1);
	assert.match(String(msg3.sent[0].form), /Only the person who searched/);

	// Non-pick input is silent.
	const msg4 = makeMessage();
	await pin.onReply({ event: { senderID: "1001", body: "hello there", messageReply: { messageID: gridID } }, message: msg4, Reply: entry, commandName: "pinterest" });
	assert.strictEqual(msg4.sent.length, 0);

	// Next page.
	const msg5 = makeMessage();
	await pin.onReply({ event: { senderID: "1001", body: "next", messageReply: { messageID: gridID } }, message: msg5, Reply: entry, commandName: "pinterest" });
	assert.strictEqual(msg5.sent.length, 1);
	assert.ok(msg5.sent[0].form.body.includes("page 2/3"));
	assert.ok(msg5.sent[0].form.attachment && msg5.sent[0].form.attachment.path === "pinterest_collage.jpg", "next page sends the collage");

	// Expired session.
	const { SESSION_TTL_MS } = pin._internal;
	const expired = { ...entry, createdAt: Date.now() - SESSION_TTL_MS - 1000, delete: () => global.GoatBot.onReply.delete(gridID) };
	const msg6 = makeMessage();
	await pin.onReply({ event: { senderID: "1001", body: "1", messageReply: { messageID: gridID } }, message: msg6, Reply: expired, commandName: "pinterest" });
	assert.strictEqual(msg6.sent.length, 1);
	assert.match(String(msg6.sent[0].form), /expired/);
	assert.ok(!global.GoatBot.onReply.has(gridID), "expired entry deleted");

	// Empty query.
	const msg7 = makeMessage();
	await pin.onStart({ args: [], message: msg7, event: { senderID: "1001" }, commandName: "pinterest" });
	assert.strictEqual(msg7.sent.length, 1);
	assert.match(String(msg7.sent[0].form), /Usage/);
});

function pinsHtmlSeeded(seed, count) {
	let out = "";
	const seg = (n) => n.toString(16).padStart(2, "0");
	for (let i = 0; i < count; i++) {
		const n = seed + i;
		const h = `${seg(n)}/${seg(n + 1)}/${seg(n + 2)}/${n.toString(16).padStart(16, "0")}`;
		out += ` https://i.pinimg.com/236x/${h}.jpg https://i.pinimg.com/474x/${h}.jpg https://i.pinimg.com/736x/${h}.jpg`;
	}
	return out;
}

test("pinterest extractRelatedQueries: dedupes, drops original, caps at 9", () => {
	const { extractRelatedQueries, MAX_RELATED_QUERIES } = pin._internal;
	const html = `"search_query":"cute cats" "search_query":"cute cat pics" "search_query":"cute cat pics"`
		+ ` "search_query":"Cute Cat Pics" "search_query":"cute cat art" "search_query":"cute cat wallpaper"`
		+ ` "search_query":"cute cat drawing" "search_query":"cute cat pfp" "search_query":"cute cat stickers"`
		+ ` "search_query":"cute cat names" "search_query":"cute cat memes" "search_query":"cute cat aesthetic"`
		+ ` "search_query":"cute cat couple" "search_query":"cute cat tattoo"`;
	assert.deepStrictEqual(extractRelatedQueries(html, "cute cats"),
		["cute cat pics", "cute cat art", "cute cat wallpaper", "cute cat drawing", "cute cat pfp", "cute cat stickers", "cute cat names", "cute cat memes", "cute cat aesthetic"]);
	assert.strictEqual(extractRelatedQueries(html, "cute cats").length, MAX_RELATED_QUERIES);
	assert.deepStrictEqual(extractRelatedQueries("", "cute cats"), []);
	assert.deepStrictEqual(extractRelatedQueries(null, "cute cats"), []);
});

test("pinterest fan-out: exact query + related searches merge, dedupe, dead page skipped", async () => {
	const { searchPinterest } = pin._internal;
	const seenUrls = [];
	axiosStub.get = async (url) => {
		seenUrls.push(url);
		if (url.includes("q=cute%20cats")) {
			// 10 exact-query pins + 3 related queries on the page.
			return { data: pinsHtmlSeeded(1, 10)
				+ ` "search_query":"cute cat pics" "search_query":"cute cat art" "search_query":"cute cat names"` };
		}
		if (url.includes("q=cute%20cat%20pics")) {
			// 8 pins, one of which (seed 1) duplicates the main page.
			return { data: pinsHtmlSeeded(11, 7) + pinsHtmlSeeded(1, 1) };
		}
		if (url.includes("q=cute%20cat%20art")) throw new Error("related page died");
		if (url.includes("q=cute%20cat%20names")) return { data: pinsHtmlSeeded(30, 5) };
		throw new Error("unexpected search URL: " + url);
	};
	const results = await searchPinterest("cute cats");
	// 10 exact + 7 new from pics (1 dup dropped) + 0 from dead art + 5 from names.
	assert.strictEqual(results.length, 22);
	assert.strictEqual(new Set(results.map((r) => r.full)).size, 22, "no duplicate images");
	assert.ok(results.slice(0, 10).every((r) => r.full.includes("/736x/")), "exact-query pins first");
	assert.strictEqual(seenUrls.length, 4, "main + 3 related fetches");
});

test("pinterest fan-out stops at MAX_RESULTS", async () => {
	const { searchPinterest, MAX_RESULTS } = pin._internal;
	const seenUrls = [];
	axiosStub.get = async (url) => {
		seenUrls.push(url);
		if (url.includes("q=cute%20cats")) return { data: pinsHtmlSeeded(1, 250) + ` "search_query":"cute cat pics"` };
		return { data: pinsHtmlSeeded(1000, 10) };
	};
	const results = await searchPinterest("cute cats");
	assert.strictEqual(results.length, MAX_RESULTS);
	assert.strictEqual(results.length, 200);
	assert.strictEqual(seenUrls.length, 1, "cap hit on the main page, no related fetch");
});

test("pinterest fan-out level 2: related-of-related fills the result set", async () => {
	const { searchPinterest } = pin._internal;
	const seenUrls = [];
	axiosStub.get = async (url) => {
		seenUrls.push(url);
		if (url.includes("q=cute%20cats")) {
			// 10 exact pins + 2 level-1 related queries.
			return { data: pinsHtmlSeeded(1, 10)
				+ ` "search_query":"cute cat pics" "search_query":"cute cat art"` };
		}
		if (url.includes("q=cute%20cat%20pics")) {
			// 5 pins + 2 level-2 related queries.
			return { data: pinsHtmlSeeded(11, 5)
				+ ` "search_query":"cute cat wallpaper" "search_query":"cute cat drawing"` };
		}
		if (url.includes("q=cute%20cat%20art")) return { data: pinsHtmlSeeded(16, 5) };
		if (url.includes("q=cute%20cat%20wallpaper")) return { data: pinsHtmlSeeded(21, 5) };
		if (url.includes("q=cute%20cat%20drawing")) return { data: pinsHtmlSeeded(26, 5) };
		throw new Error("unexpected search URL: " + url);
	};
	const results = await searchPinterest("cute cats");
	// 10 exact + 5 pics + 5 art + 5 wallpaper + 5 drawing = 30.
	assert.strictEqual(results.length, 30);
	assert.strictEqual(new Set(results.map((r) => r.full)).size, 30, "no duplicate images");
	assert.strictEqual(seenUrls.length, 5, "main + 2 level-1 + 2 level-2 fetches");
	assert.ok(seenUrls.some((u) => u.includes("q=cute%20cat%20wallpaper")), "level-2 query fetched");
});

test("mj mocked flow: submit -> poll -> grid -> U-pick", async () => {
	global.GoatBot.config.midjourney = {}; // defaults: VPS primary, Railway fallback
	process.env.MJ_API_KEY = "k-test";
	const TASK = { id: "mj_test1", status: "completed", imageUrl: "https://cdn.example.com/grid.webp", images: ["https://cdn.example.com/u1.jpg", "https://cdn.example.com/u2.jpg", "https://cdn.example.com/u3.jpg", "https://cdn.example.com/u4.jpg"] };
	const postCalls = [];
	axiosStub.post = async (url, body) => {
		postCalls.push({ url, body });
		assert.strictEqual(url, "http://137.66.3.77:8080/v1/generate", "submit goes to VPS primary");
		assert.strictEqual(body.wait, false);
		return { data: { id: "mj_test1", status: "processing" } };
	};
	axiosStub.get = async (url) => {
		assert.ok(url.startsWith("http://137.66.3.77:8080/v1/tasks/mj_test1/wait?timeout="), "poll uses /wait on same base");
		return { data: TASK };
	};
	const msg = makeMessage();
	await mj.onStart({ args: ["--niji", "a", "cute", "fox"], message: msg, event: { senderID: "1001", threadID: "2001", messageID: "cmd2" }, commandName: "mj" });
	assert.strictEqual(postCalls.length, 1);
	assert.strictEqual(postCalls[0].body.botType, "NIJI_JOURNEY");
	assert.strictEqual(postCalls[0].body.prompt, "a cute fox", "--niji stripped from prompt");
	assert.strictEqual(msg.reactions.map((r) => r.emoji).join(""), "⏳✅");
	assert.strictEqual(msg.sent.length, 2, "'generating' + grid messages");
	const gridMsg = msg.sent[1].form;
	assert.ok(gridMsg.attachment && gridMsg.body.includes("Niji Image Generated") && gridMsg.body.includes("U1 | U2 | U3 | U4") && gridMsg.body.includes("U1-U4"));
	assert.ok(streamCalls.includes("https://cdn.example.com/grid.webp"), "grid streamed from task.imageUrl (webp as-is)");
	const gridID = msg.sent[1].id;
	const entry = global.GoatBot.onReply.get(gridID);
	assert.ok(entry && entry.images.length === 4 && entry.author === "1001", "onReply armed with 4 singles, generator-only");

	// U2 pick.
	const msg2 = makeMessage();
	await mj.onReply({ event: { senderID: "1001", body: "U2", messageReply: { messageID: gridID } }, message: msg2, Reply: entry });
	assert.strictEqual(msg2.sent.length, 1);
	assert.strictEqual(msg2.sent[0].form.body, "U2");
	assert.ok(msg2.sent[0].form.attachment);
	assert.strictEqual(streamCalls[streamCalls.length - 1], "https://cdn.example.com/u2.jpg");

	// Wrong sender + non-pick.
	const msg3 = makeMessage();
	await mj.onReply({ event: { senderID: "9999", body: "U1", messageReply: { messageID: gridID } }, message: msg3, Reply: entry });
	assert.strictEqual(msg3.sent.length, 1);
	assert.match(String(msg3.sent[0].form), /Only the person who generated/);
	const msg4 = makeMessage();
	await mj.onReply({ event: { senderID: "1001", body: "nice!", messageReply: { messageID: gridID } }, message: msg4, Reply: entry });
	assert.strictEqual(msg4.sent.length, 0, "non-pick reply to grid is silent");
});

test("mj fallback: dead primary retries submit once on Railway", async () => {
	global.GoatBot.config.midjourney = {}; // defaults: VPS primary, Railway fallback
	process.env.MJ_API_KEY = "k-test";
	const TASK = { id: "mj_test2", status: "completed", imageUrl: "https://cdn.example.com/grid.webp", images: ["https://cdn.example.com/u1.jpg", "https://cdn.example.com/u2.jpg", "https://cdn.example.com/u3.jpg", "https://cdn.example.com/u4.jpg"] };
	const postCalls = [];
	let firstPost = true;
	axiosStub.post = async (url) => {
		postCalls.push(url);
		if (firstPost) { firstPost = false; throw new Error("connect ECONNREFUSED"); }
		return { data: { id: "mj_test2", status: "processing" } };
	};
	axiosStub.get = async (url) => {
		assert.ok(url.startsWith("https://trueai-mj-api-production.up.railway.app/v1/tasks/mj_test2/wait"), "poll follows the fallback base");
		return { data: TASK };
	};
	const msg = makeMessage();
	await mj.onStart({ args: ["a", "castle"], message: msg, event: { senderID: "1002", threadID: "2001", messageID: "cmd3" }, commandName: "mj" });
	assert.strictEqual(postCalls.length, 2);
	assert.ok(postCalls[0].includes("137.66.3.77") && postCalls[1].includes("railway.app"));
	assert.strictEqual(msg.sent.length, 2);
	assert.ok(msg.sent[1].form.attachment, "fallback generation still sent the grid");
});

test("mj refuses without a key; empty prompt gets usage", async () => {
	const msg = makeMessage();
	await mj.onStart({ args: ["a", "castle"], message: msg, event: { senderID: "1001" }, commandName: "mj" });
	assert.strictEqual(msg.sent.length, 1);
	assert.match(String(msg.sent[0].form), /MJ_API_KEY/);
	const msg2 = makeMessage();
	await mj.onStart({ args: ["--niji"], message: msg2, event: { senderID: "1001" }, commandName: "mj" });
	assert.strictEqual(msg2.sent.length, 1);
	assert.match(String(msg2.sent[0].form), /Usage/);
});
