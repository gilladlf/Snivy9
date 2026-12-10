"use strict";
// tests/unit/handlers.test.js
//
// Handler dispatch (unit level): the REAL canUseCommand / getRole code
// extracted from bot/handler/handlerEvents.js (the core agent's ad-hoc
// /tmp/test-handlers.js, re-created here as repo tests), the O(1)
// arrayIndex lookups, CooldownManager behavior, and the handler require
// smoke test.
//
// Behavioral dispatch (role gates, cooldown/countDown) is covered in
// tests/e2e/dispatch.test.js against the real handler.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, resetState, ROOT } = require("../helpers/globals");
setupGlobals({ useRealUtils: true });

const { evalFunction, readSource } = require("../helpers/extract");
const handlerSrc = readSource("bot/handler/handlerEvents.js");

const canUseCommand = evalFunction(handlerSrc, "canUseCommand");

beforeEach(() => {
	resetState();
	// getRole tests need role lists; resetState empties them, so set per test.
});

test("canUseCommand: 36-case role matrix (role 2 must NOT bypass 3/4/5)", () => {
	const matrix = {
		5: { 0: true, 1: true, 2: true, 3: true, 4: true, 5: true },
		4: { 0: true, 1: true, 2: true, 3: true, 4: true, 5: true },
		2: { 0: true, 1: true, 2: true, 3: false, 4: false, 5: false },
		3: { 0: true, 1: false, 2: false, 3: true, 4: false, 5: false },
		1: { 0: true, 1: true, 2: false, 3: false, 4: false, 5: false },
		0: { 0: true, 1: false, 2: false, 3: false, 4: false, 5: false }
	};
	let cases = 0;
	for (const [role, needs] of Object.entries(matrix)) {
		for (const [need, want] of Object.entries(needs)) {
			assert.strictEqual(canUseCommand(Number(role), Number(need)), want,
				`canUseCommand(${role}, ${need}) should be ${want}`);
			cases++;
		}
	}
	assert.strictEqual(cases, 36);
});

test("getRole: 11 cases incl. numeric IDs and expired premium", () => {
	global.GoatBot.config.master = ["100"];
	global.GoatBot.config.devUsers = ["101"];
	global.GoatBot.config.adminBot = ["102"];
	global.GoatBot.config.premiumUsers = ["103", "104"];
	global.db.allUserData = [
		{ userID: "104", data: { premiumExpireTime: Date.now() - 1000 } } // expired premium
	];
	// getRole references module-scope userIndex — provide it via a shim.
	const { userIndex } = withUnrefedTimers(() => require(path.join(ROOT, "func", "arrayIndex.js")));
	const getRole = evalFunction(handlerSrc, "getRole", { userIndex });

	const thread = { adminIDs: ["105", 106] }; // string + numeric admin IDs
	assert.strictEqual(getRole(thread, "100"), 5, "master");
	assert.strictEqual(getRole(thread, 101), 4, "dev (numeric senderID)");
	assert.strictEqual(getRole(thread, "102"), 2, "adminBot");
	assert.strictEqual(getRole(thread, "103"), 3, "premium");
	assert.strictEqual(getRole(thread, "104"), 0, "expired premium, not group admin");
	assert.strictEqual(getRole({ adminIDs: ["104"] }, "104"), 1, "expired premium + group admin");
	assert.strictEqual(getRole(thread, "105"), 1, "group admin (string)");
	assert.strictEqual(getRole(thread, 106), 1, "group admin (numeric senderID vs numeric adminID)");
	assert.strictEqual(getRole(thread, "999"), 0, "everyone");
	assert.strictEqual(getRole(null, "999"), 0, "no thread data");
	assert.strictEqual(getRole(thread, null), 0, "no sender");
});

test("handler modules require cleanly (smoke test)", () => {
	const handlerCheckDB = withUnrefedTimers(() => require(path.join(ROOT, "bot", "handler", "handlerCheckData.js")));
	const handlerEvents = withUnrefedTimers(() => require(path.join(ROOT, "bot", "handler", "handlerEvents.js")));
	const handlerAction = withUnrefedTimers(() => require(path.join(ROOT, "bot", "handler", "handlerAction.js")));
	assert.strictEqual(typeof handlerCheckDB, "function");
	assert.strictEqual(typeof handlerEvents, "function");
	assert.strictEqual(typeof handlerAction, "function");
});

test("handlerEvents reads countDown ?? cooldowns (no silent 1s fallback)", () => {
	assert.ok(handlerSrc.includes("command.config.countDown ?? command.config.cooldowns"),
		"handler must honour both countDown and cooldowns");
});

test("arrayIndex: O(1) lookups survive all controller mutation styles", () => {
	const { createArrayIndex } = withUnrefedTimers(() => require(path.join(ROOT, "func", "arrayIndex.js")));
	let arr = [
		{ threadID: "1", name: "one" },
		{ threadID: "2", name: "two" },
		{ threadID: "3", name: "three" }
	];
	const index = createArrayIndex(() => arr, "threadID");
	assert.strictEqual(index.get("2").name, "two");
	assert.strictEqual(index.has("3"), true);
	assert.strictEqual(index.has("9"), false);
	assert.strictEqual(index.get("9"), undefined);

	// create: push()
	arr.push({ threadID: "4", name: "four" });
	assert.strictEqual(index.get("4").name, "four");
	// update: in-place replacement (same index, new object)
	arr[1] = { threadID: "2", name: "TWO" };
	assert.strictEqual(index.get("2").name, "TWO", "in-place replacement must be visible");
	// delete: splice() (indices shift)
	arr.splice(0, 1);
	assert.strictEqual(index.get("1"), undefined, "deleted entry must be gone");
	assert.strictEqual(index.get("2").name, "TWO", "survivors still resolve after splice");
	assert.strictEqual(index.get("3").name, "three");
	// whole-array replacement
	arr = [{ threadID: "7", name: "seven" }];
	assert.strictEqual(index.get("7").name, "seven");
	assert.strictEqual(index.get("2"), undefined);
	// numeric IDs normalize to strings
	assert.strictEqual(index.get(7).name, "seven");
});

test("cooldownManager: set/check/expire per command+user", async () => {
	const cooldownManager = withUnrefedTimers(() => require(path.join(ROOT, "func", "cooldownManager.js")));
	cooldownManager.clear();

	// Fresh user is allowed.
	assert.deepStrictEqual(
		cooldownManager.checkCooldown("ping", "u1", 60000),
		{ onCooldown: false, remainingTime: 0 });
	// After setting, the same user is blocked, another user is not.
	cooldownManager.setCooldown("ping", "u1");
	const blocked = cooldownManager.checkCooldown("ping", "u1", 60000);
	assert.strictEqual(blocked.onCooldown, true);
	assert.ok(blocked.remainingTime > 0 && blocked.remainingTime <= 60,
		`remainingTime should be 1-60s, got ${blocked.remainingTime}`);
	assert.strictEqual(cooldownManager.checkCooldown("ping", "u2", 60000).onCooldown, false);
	assert.strictEqual(cooldownManager.checkCooldown("other", "u1", 60000).onCooldown, false);
	// A short cooldown expires.
	cooldownManager.setCooldown("fast", "u1");
	assert.strictEqual(cooldownManager.checkCooldown("fast", "u1", 30).onCooldown, true);
	await new Promise((r) => setTimeout(r, 50));
	assert.strictEqual(cooldownManager.checkCooldown("fast", "u1", 30).onCooldown, false);
	cooldownManager.clear();
});

test("getRole: production owner UID 100000000000001 resolves to master (role 5)", () => {
	// Production config.json lists the owner UID in master + adminBot +
	// devUsers + DEV. getRole checks master FIRST, so the owner is role
	// 5 — which is in the noPrefix set {2, 4, 5} (see the prefix-less
	// dispatch tests in tests/e2e/dispatch.test.js).
	global.GoatBot.config.master = ["100000000000001"];
	global.GoatBot.config.devUsers = ["100000000000001"];
	global.GoatBot.config.adminBot = ["100000000000001"];
	const { userIndex } = withUnrefedTimers(() => require(path.join(ROOT, "func", "arrayIndex.js")));
	const getRole = evalFunction(handlerSrc, "getRole", { userIndex });
	const thread = { adminIDs: [] };
	assert.strictEqual(getRole(thread, "100000000000001"), 5, "owner in master => role 5");
	assert.strictEqual(getRole(thread, 100000000000001), 5, "numeric senderID also resolves");
	assert.ok([2, 4, 5].includes(5), "role 5 is in the noPrefix set");
});

test("removeCommandNameFromBody (parameters version): strips with or without prefix", () => {
	// The parameters version (bot/handler/handlerEvents.js `parameters`
	// object) is what onReply/onReaction handlers receive; the onStart
	// local version is covered through full dispatch in
	// tests/e2e/dispatch.test.js. Both share the same regex.
	const getType = evalFunction(handlerSrc, "getType");
	const strip = evalFunction(handlerSrc, "removeCommandNameFromBody", {
		nullAndUndefined: [undefined, null],
		getType
	});
	// Prefixed behavior is unchanged.
	assert.strictEqual(strip("-mj a cat", "-", "mj"), "a cat");
	assert.strictEqual(strip("- mj a cat", "-", "mj"), "a cat", "prefix + space + name");
	assert.strictEqual(strip("-mj", "-", "mj"), "");
	assert.strictEqual(strip("-MJ a cat", "-", "mj"), "a cat", "case-insensitive");
	// Prefix-less (noPrefix admin) bodies strip the same way.
	assert.strictEqual(strip("mj a cat", "-", "mj"), "a cat", "no-prefix body must strip the command name");
	assert.strictEqual(strip("mj", "-", "mj"), "");
	assert.strictEqual(strip("MJ a cat", "-", "mj"), "a cat", "case-insensitive, no prefix");
	// Bodies that do not start with the command name are untouched.
	assert.strictEqual(strip("hello world", "-", "mj"), "hello world");
	assert.strictEqual(strip("please mj a cat", "-", "mj"), "please mj a cat");
});

test("computeReplyDelay: bounded 800ms-3s by default, scales with length", () => {
	const handlerEvents = withUnrefedTimers(() => require(path.join(ROOT, "bot", "handler", "handlerEvents.js")));
	const { computeReplyDelay } = handlerEvents;
	assert.strictEqual(typeof computeReplyDelay, "function");
	const zero = () => 0;
	const max = () => 1;
	// Empty body: min + 0 reading + 0 jitter = exactly min.
	assert.strictEqual(computeReplyDelay("", {}, zero), 800);
	// Empty body, max jitter: 800 + 0 + 700 = 1500.
	assert.strictEqual(computeReplyDelay("", {}, max), 1500);
	// Short message stays near the floor.
	const short = computeReplyDelay("hi", {}, zero);
	assert.strictEqual(short, 830, "800 + 2 chars * 15ms");
	// Long message hits the ceiling (reading capped at 1500ms).
	assert.strictEqual(computeReplyDelay("x".repeat(1000), {}, max), 3000);
	assert.strictEqual(computeReplyDelay("x".repeat(100), {}, zero), 2300, "800 + 1500 reading, no jitter");
	// Custom bounds are honoured.
	assert.strictEqual(computeReplyDelay("hello", { minMs: 10, maxMs: 20 }, zero), 20, "capped at maxMs");
	assert.strictEqual(computeReplyDelay("", { minMs: 10, maxMs: 20 }, zero), 10);
	// 500 random samples never leave the bounds.
	for (let i = 0; i < 500; i++) {
		const d = computeReplyDelay("some message here");
		assert.ok(d >= 800 && d <= 3000, `delay ${d} out of bounds`);
	}
});
