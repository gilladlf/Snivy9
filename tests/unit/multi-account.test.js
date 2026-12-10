"use strict";
// tests/unit/multi-account.test.js
//
// Multi-account switching (MOCKED — no network, no Facebook account):
// the REAL bot/login/multiAccountManager.js singleton (it loads in
// isolation; it only needs global.utils.log at require time) plus the
// REAL switchToNextAccount orchestration extracted from bot/login/login.js
// (login.js itself is never required — it starts the real login flow at
// module scope).
//
// Simulated "login" is the switch decision itself: failure of the current
// account -> switchToNextAccount moves to the next file; exhaustion ->
// switchToNextAccount returns false cleanly; success ->
// markCurrentAsWorking keeps the current account. The login() error
// callback inside startBot that CALLS switchToNextAccount cannot be
// unit-tested without the real flow (see report).

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { installStubs } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, resetState, logCapture, ROOT } = require("../helpers/globals");
setupGlobals();

// multiAccountManager destructures `log` from global.utils at require time.
const manager = require(path.join(ROOT, "bot", "login", "multiAccountManager.js"));
const { extractFunction, readSource } = require("../helpers/extract");

// Same async-extraction caveat as login-flow.test.js: evalFunction drops
// the `async` keyword, so restore it before evaluating.
function evalAsyncFunction(source, name, deps = {}) {
	const src = "async " + extractFunction(source, name);
	const names = Object.keys(deps);
	const values = names.map((k) => deps[k]);
	const factory = new Function(...names, `${src}; return ${name};`); // eslint-disable-line no-new-func
	return factory(...values);
}

const loginSrc = readSource("bot/login/login.js");
const ORIGINAL_CWD = process.cwd();

function resetManager() {
	manager.accounts = [];
	manager.currentIndex = 0;
	manager.failedAccounts.clear();
	manager.lastSwitchTime = 0;
	manager.isSwitching = false;
	manager.switchCount = 0;
	manager.singleAccountRetryCount = 0;
}

let tmpDir;

beforeEach(() => {
	resetState();
	resetManager();
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "goat-multiacct-"));
	delete global.client.dirAccount;
});

afterEach(() => {
	process.chdir(ORIGINAL_CWD);
	resetManager();
	delete global.client.dirAccount;
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

// Run scanAccounts() with cwd pointed at a temp dir containing the given
// fixture account files. Restores cwd immediately afterwards.
function scanInTempDir(files) {
	for (const file of files) fs.writeFileSync(path.join(tmpDir, file), "fake-session");
	process.chdir(tmpDir);
	try {
		return manager.scanAccounts();
	} finally {
		process.chdir(ORIGINAL_CWD);
	}
}

function basenames(list) {
	return list.map((p) => path.basename(p));
}

// switchToNextAccount with mocked stopListening / startBot / setTimeout.
// The fake setTimeout captures the 3s restart callback instead of waiting.
function makeSwitchToNextAccount({ stopListeningImpl = async () => {}, failStop = false } = {}) {
	const calls = { stopListening: 0, startBot: 0, timers: [] };
	const stopListening = async () => {
		calls.stopListening++;
		if (failStop) throw new Error("stop failed");
		return stopListeningImpl();
	};
	const startBot = () => { calls.startBot++; };
	const fakeSetTimeout = (fn, ms) => {
		calls.timers.push({ fn, ms });
		return 1;
	};
	const fn = evalAsyncFunction(loginSrc, "switchToNextAccount", {
		multiAccountManager: manager,
		log: { info: () => {}, warn: (...a) => logCapture.lines.push({ level: "warn", message: String(a[1] ?? a[0] ?? "") }), err: (...a) => logCapture.lines.push({ level: "err", message: String(a[1] ?? a[0] ?? "") }) },
		stopListening,
		startBot,
		setTimeout: fakeSetTimeout,
		path
	});
	return { fn, calls };
}

// ---------------------------------------------------------------------------
// scanAccounts()
// ---------------------------------------------------------------------------

test("scanAccounts: finds account.txt + account2/3.txt in order", () => {
	const count = scanInTempDir(["account.txt", "account2.txt", "account3.txt"]);
	assert.strictEqual(count, 3);
	assert.deepStrictEqual(basenames(manager.accounts), ["account.txt", "account2.txt", "account3.txt"]);
	assert.ok(logCapture.lines.some((l) => l.message.includes("Found 3 account(s)")));
});

test("scanAccounts: JSON accounts are found after the txt ones", () => {
	const count = scanInTempDir(["account.txt", "account.json", "account2.json"]);
	assert.strictEqual(count, 3);
	assert.deepStrictEqual(basenames(manager.accounts), ["account.txt", "account.json", "account2.json"]);
});

test("scanAccounts: stops at the first gap in the numbering", () => {
	const count = scanInTempDir(["account.txt", "account3.txt"]);
	assert.strictEqual(count, 1, "account3.txt is unreachable without account2.txt");
	assert.deepStrictEqual(basenames(manager.accounts), ["account.txt"]);
});

test("scanAccounts: account2.txt alone is found (no primary needed)", () => {
	const count = scanInTempDir(["account2.txt"]);
	assert.strictEqual(count, 1);
	assert.deepStrictEqual(basenames(manager.accounts), ["account2.txt"]);
});

test("scanAccounts: no account files -> 0 and a warning", () => {
	const count = scanInTempDir([]);
	assert.strictEqual(count, 0);
	assert.deepStrictEqual(manager.accounts, []);
	assert.ok(logCapture.lines.some((l) => l.level === "warn" && l.message.includes("No account files found")));
});

// ---------------------------------------------------------------------------
// Switch primitives (manager level)
// ---------------------------------------------------------------------------

test("nextAccount: failure of the current account switches to the next", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account.txt");
	const next = manager.nextAccount();
	assert.strictEqual(next, "/tmp/account2.txt");
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account2.txt");
	assert.strictEqual(manager.switchCount, 1);
	assert.ok(manager.failedAccounts.has("/tmp/account.txt"), "failed account is remembered");
	assert.ok(manager.lastSwitchTime > 0, "switch timestamp recorded");
});

test("hasMoreAccounts: true with two fresh accounts, false on the last one", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	assert.strictEqual(manager.hasMoreAccounts(), true);
	manager.nextAccount(); // now on the last account, first failed
	assert.strictEqual(manager.hasMoreAccounts(), false);
});

test("exhaustion (manager level): nextAccount past the end CYCLES to the first", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	manager.nextAccount(); // -> account2, account failed
	manager.nextAccount(); // past the end: cycles
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account.txt");
	assert.strictEqual(manager.failedAccounts.size, 0, "the failed set is cleared on cycle");
	assert.ok(logCapture.lines.some((l) => l.message.includes("All accounts exhausted, cycling back")));
	// NOTE: the manager never reports exhaustion as a terminal state — the
	// clean stop is hasMoreAccounts() (tested via switchToNextAccount below).
});

test("canSwitch: blocked while switching and inside the 30s cooldown", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	assert.strictEqual(manager.canSwitch(), true, "fresh manager can switch");
	manager.isSwitching = true;
	assert.strictEqual(manager.canSwitch(), false, "concurrent switch blocked");
	manager.isSwitching = false;
	manager.lastSwitchTime = Date.now();
	assert.strictEqual(manager.canSwitch(), false, "cooldown active right after a switch");
	manager.lastSwitchTime = Date.now() - 31000;
	assert.strictEqual(manager.canSwitch(), true, "cooldown over after 30s");
});

test("getAvailableAccounts excludes failed accounts", () => {
	manager.accounts = ["/tmp/a.txt", "/tmp/b.txt", "/tmp/c.txt"];
	manager.failedAccounts.add("/tmp/b.txt");
	assert.deepStrictEqual(manager.getAvailableAccounts(), ["/tmp/a.txt", "/tmp/c.txt"]);
});

test("markCurrentAsWorking: successful login clears the failed flag", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	manager.nextAccount(); // account failed, now on account2
	assert.ok(manager.failedAccounts.has("/tmp/account.txt"));
	// Simulate: the cycled-back first account logs in successfully.
	manager.currentIndex = 0;
	manager.markCurrentAsWorking();
	assert.ok(!manager.failedAccounts.has("/tmp/account.txt"));
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account.txt");
	assert.strictEqual(manager.switchCount, 1, "a successful login triggers no switch");
});

test("isSingleAccount: 0 or 1 accounts, not 2", () => {
	manager.accounts = [];
	assert.strictEqual(manager.isSingleAccount(), true);
	manager.accounts = ["/tmp/account.txt"];
	assert.strictEqual(manager.isSingleAccount(), true);
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	assert.strictEqual(manager.isSingleAccount(), false);
});

test("getRetryDelay: exponential backoff 30s -> 45s, capped at 300s", () => {
	assert.strictEqual(manager.getRetryDelay(0), 30000);
	assert.strictEqual(manager.getRetryDelay(1), 45000);
	assert.strictEqual(manager.getRetryDelay(2), 67500);
	assert.strictEqual(manager.getRetryDelay(10), 300000, "capped at 5 minutes");
	assert.strictEqual(manager.getRetryDelay(100), 300000);
});

test("getStats: reports totals, current account, failed/available lists", () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	manager.nextAccount();
	const stats = manager.getStats();
	assert.strictEqual(stats.totalAccounts, 2);
	assert.strictEqual(stats.currentIndex, 1);
	assert.strictEqual(stats.currentAccount, "account2.txt");
	assert.deepStrictEqual(stats.failedAccounts, ["account.txt"]);
	assert.deepStrictEqual(stats.availableAccounts, ["account2.txt"]);
	assert.strictEqual(stats.switchCount, 1);
	assert.strictEqual(stats.canSwitch, false, "cooldown active right after the switch");
});

// ---------------------------------------------------------------------------
// switchToNextAccount (login.js orchestration, extracted)
// ---------------------------------------------------------------------------

test("switchToNextAccount: login failure switches and restarts the bot", async () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	const { fn, calls } = makeSwitchToNextAccount();
	const switched = await fn("Login failed: checkpoint");
	assert.strictEqual(switched, true);
	assert.strictEqual(calls.stopListening, 1, "old listener stopped before switching");
	assert.strictEqual(global.client.dirAccount, "/tmp/account2.txt");
	assert.strictEqual(manager.isSwitching, true, "still switching until the restart timer fires");
	assert.strictEqual(calls.startBot, 0, "bot not restarted yet");
	assert.strictEqual(calls.timers.length, 1);
	assert.strictEqual(calls.timers[0].ms, 3000, "restart delayed 3s");
	// Fire the captured timer: the bot restarts with the new account.
	calls.timers[0].fn();
	assert.strictEqual(calls.startBot, 1);
	assert.strictEqual(manager.isSwitching, false);
});

test("switchToNextAccount: exhaustion is a clean failure (false, no switch, no hang)", async () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	manager.nextAccount(); // now on the last account; first has failed
	manager.lastSwitchTime = 0; // cooldown must not mask the exhaustion path
	const { fn, calls } = makeSwitchToNextAccount();
	const switched = await fn("Login failed: checkpoint");
	assert.strictEqual(switched, false);
	assert.strictEqual(calls.stopListening, 0, "no switch attempted");
	assert.strictEqual(calls.startBot, 0);
	assert.strictEqual(calls.timers.length, 0);
	assert.strictEqual(global.client.dirAccount, undefined, "dirAccount untouched");
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account2.txt", "still on the last account");
	assert.ok(logCapture.lines.some((l) => l.message.includes("No more accounts available")));
});

test("switchToNextAccount: cooldown active is a clean failure (false, no switch)", async () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	manager.lastSwitchTime = Date.now();
	const { fn, calls } = makeSwitchToNextAccount();
	assert.strictEqual(await fn("Login failed"), false);
	assert.strictEqual(calls.stopListening, 0);
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account.txt");
	assert.ok(logCapture.lines.some((l) => l.message.includes("Switch cooldown active")));
});

test("switchToNextAccount: stopListening failure is a clean failure, flag reset", async () => {
	manager.accounts = ["/tmp/account.txt", "/tmp/account2.txt"];
	const { fn, calls } = makeSwitchToNextAccount({ failStop: true });
	assert.strictEqual(await fn("Login failed"), false);
	assert.strictEqual(calls.stopListening, 1);
	assert.strictEqual(manager.isSwitching, false, "flag reset so a later switch is possible");
	assert.strictEqual(calls.startBot, 0);
	assert.strictEqual(manager.getCurrentAccount(), "/tmp/account.txt", "no switch happened");
});
