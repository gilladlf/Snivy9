"use strict";
// tests/unit/login-flow.test.js
//
// Login flow (MOCKED — no network, no Facebook account): fbstate parsing
// for the four accepted formats (README-RUN.md §account.txt), missing /
// malformed account handling, and the EAAAA token leg (getFbstate.js).
//
// bot/login/login.js is NEVER required here: it calls startBot() at module
// scope, which would start the real login flow. The functions under test
// are extracted from its source with tests/helpers/extract.js (the
// established pattern) and evaluated with stubbed free variables, so the
// tests run the REAL parsing code.
//
// NOTE: evalFunction cannot eval `async function` (it slices from
// "function name(", dropping the async keyword, so `await` breaks).
// evalAsyncFunction below is the same idea with the keyword restored.

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { installStubs } = require("../helpers/stub-deps");
installStubs();
const { setupGlobals, resetState, logCapture } = require("../helpers/globals");
setupGlobals();
const { extractFunction, evalFunction, readSource } = require("../helpers/extract");
// Real auto-create helpers (no *.example template ships anymore — the
// missing-account path creates account.txt from the embedded default).
const { accountTemplate, createAccountFile } = require(path.join(__dirname, "..", "..", "bot/login/defaultAccount.js"));

const loginSrc = readSource("bot/login/login.js");

function evalAsyncFunction(source, name, deps = {}) {
	const src = "async " + extractFunction(source, name);
	const names = Object.keys(deps);
	const values = names.map((k) => deps[k]);
	const factory = new Function(...names, `${src}; return ${name};`); // eslint-disable-line no-new-func
	return factory(...values);
}

// Pure helpers, extracted from the real login.js source.
const isNetScapeCookie = evalFunction(loginSrc, "isNetScapeCookie");
const netScapeToCookies = evalFunction(loginSrc, "netScapeToCookies");
const filterKeysAppState = evalFunction(loginSrc, "filterKeysAppState");
const pushI_user = evalFunction(loginSrc, "pushI_user", {
	facebookAccount: { i_user: "999" }
});

const FAKE_COOKIES = [
	{ key: "c_user", value: "111" },
	{ key: "xs", value: "222" },
	{ key: "datr", value: "333" },
	{ key: "fr", value: "444" },
	{ key: "sb", value: "555" }
];

// ---------------------------------------------------------------------------
// getFbstate.js (EAAAA leg): the module is `module.exports = async function`
// (no name), so it is evaluated with a fake `require` returning a fake
// axios instead of going through extract.js. Still the real source.
// ---------------------------------------------------------------------------
function loadGetFbstate(fakeAxios) {
	const src = readSource("bot/login/getFbstate.js");
	const factory = new Function("require", "module", "exports", // eslint-disable-line no-new-func
		`${src}\n;return module.exports;`);
	return factory(() => fakeAxios, { exports: {} }, {});
}

// ---------------------------------------------------------------------------
// getAppStateToLogin harness: extracted async function with stubbed deps.
// process.exit is stubbed to throw (sentinel) so exit-1 paths are observable.
// process.stdin.isTTY is forced false so the headless branch is taken
// deterministically (never the interactive readline prompt).
// ---------------------------------------------------------------------------
const realExit = process.exit;
let exitCalls;
let tmpDir;
let origIsTTY;

function makeGetAppState(accountPath, fakeGetFbstate) {
	return evalAsyncFunction(loginSrc, "getAppStateToLogin", {
		existsSync: fs.existsSync,
		readFileSync: fs.readFileSync,
		dirAccount: accountPath,
		log: { info: () => {}, warn: (...a) => logCapture.lines.push({ level: "warn", message: String(a[1] ?? a[0] ?? "") }), err: (...a) => logCapture.lines.push({ level: "err", message: String(a[1] ?? a[0] ?? "") }), error: (...a) => logCapture.lines.push({ level: "err", message: String(a[1] ?? a[0] ?? "") }) },
		createAccountFile,
		getText: (section, key) => `${section}.${key}`,
		colors: { green: (s) => s, red: (s) => s },
		createOraDots: () => ({ _start() {}, _stop() {}, text: "" }),
		isNetScapeCookie,
		netScapeToCookies,
		path,
		spin: undefined,
		require: (id) => {
			if (id === "./getFbstate.js") {
				if (!fakeGetFbstate) throw new Error("getFbstate required but no fake provided");
				return fakeGetFbstate;
			}
			throw new Error(`unexpected require(${id}) in getAppStateToLogin`);
		}
	});
}

function writeAccount(name, content) {
	const file = path.join(tmpDir, name);
	fs.writeFileSync(file, content);
	return file;
}

function assertExit1(err) {
	assert.strictEqual(err.exitCode, 1, `expected process.exit(1), got: ${err && err.message}`);
	assert.deepStrictEqual(exitCalls, [1]);
	return true;
}

beforeEach(() => {
	resetState();
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "goat-login-test-"));
	exitCalls = [];
	process.exit = (code) => {
		exitCalls.push(code);
		const err = new Error(`process.exit(${code})`);
		err.exitCode = code;
		throw err;
	};
	origIsTTY = process.stdin && process.stdin.isTTY;
	try {
		Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
	} catch (_) { /* stdin not configurable — runner stdin is a pipe anyway */ }
});

afterEach(() => {
	process.exit = realExit;
	try {
		Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, configurable: true });
	} catch (_) { /* ignore */ }
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("isNetScapeCookie: true for a Netscape line, false otherwise", () => {
	assert.strictEqual(isNetScapeCookie(".facebook.com\tTRUE\t/\tTRUE\t1893456000\tc_user\t111"), true);
	assert.strictEqual(isNetScapeCookie('[{"key":"c_user","value":"111"}]'), false);
	assert.strictEqual(isNetScapeCookie("c_user=111; xs=222"), false);
	assert.strictEqual(isNetScapeCookie(""), false);
	assert.strictEqual(isNetScapeCookie(null), false);
	assert.strictEqual(isNetScapeCookie(42), false);
});

test("netScapeToCookies: parses lines, skips comments and short lines", () => {
	const input = [
		"# Netscape HTTP Cookie File",
		".facebook.com\tTRUE\t/\tTRUE\t1893456000\tc_user\t111",
		".facebook.com\tFALSE\t/\tFALSE\t1893456000\txs\t222",
		"too\tfew\tfields",
		"",
		".facebook.com\tTRUE\t/\tTRUE\t1893456000\tsb\t555"
	].join("\n");
	const cookies = netScapeToCookies(input);
	assert.strictEqual(cookies.length, 3);
	assert.deepStrictEqual(
		cookies.map((c) => ({ key: c.key, value: c.value, domain: c.domain, path: c.path, hostOnly: c.hostOnly })),
		[
			{ key: "c_user", value: "111", domain: ".facebook.com", path: "/", hostOnly: true },
			{ key: "xs", value: "222", domain: ".facebook.com", path: "/", hostOnly: false },
			{ key: "sb", value: "555", domain: ".facebook.com", path: "/", hostOnly: true }
		]
	);
	assert.strictEqual(cookies[0].creation, new Date(1893456000 * 1000).toISOString());
	assert.ok(!isNaN(Date.parse(cookies[0].lastAccessed)), "lastAccessed is an ISO date");
});

test("filterKeysAppState: keeps only the six session keys", () => {
	const inState = [
		...FAKE_COOKIES,
		{ key: "i_user", value: "999" },
		{ key: "m_pixel_ratio", value: "2" },
		{ key: "wd", value: "1280x720" },
		{ key: "x-referer", value: "https://x" }
	];
	const out = filterKeysAppState(inState);
	assert.deepStrictEqual(out.map((c) => c.key), ["c_user", "xs", "datr", "fr", "sb", "i_user"]);
});

test("pushI_user: appends the i_user cookie (explicit value, else config)", () => {
	const withValue = pushI_user([], "123");
	assert.strictEqual(withValue.length, 1);
	assert.strictEqual(withValue[0].key, "i_user");
	assert.strictEqual(withValue[0].value, "123");
	assert.strictEqual(withValue[0].domain, "facebook.com");
	const fromConfig = pushI_user([]);
	assert.strictEqual(fromConfig[0].value, "999", "falls back to facebookAccount.i_user");
});

// ---------------------------------------------------------------------------
// getAppStateToLogin: the four accepted formats
// ---------------------------------------------------------------------------

test("getAppStateToLogin: JSON cookie array format", async () => {
	const file = writeAccount("account.txt", JSON.stringify(FAKE_COOKIES));
	const appState = await makeGetAppState(file)();
	assert.strictEqual(appState.length, 5);
	assert.deepStrictEqual(appState.map((c) => [c.key, c.value]), FAKE_COOKIES.map((c) => [c.key, c.value]));
	for (const cookie of appState) {
		assert.strictEqual(cookie.domain, "facebook.com");
		assert.strictEqual(cookie.path, "/");
		assert.strictEqual(cookie.hostOnly, false);
		assert.ok(!isNaN(Date.parse(cookie.creation)));
	}
	assert.deepStrictEqual(exitCalls, [], "no exit on valid input");
});

test("getAppStateToLogin: JSON array with `name` fields is mapped to `key`", async () => {
	const file = writeAccount("account.txt", JSON.stringify([
		{ name: "c_user", value: "111" },
		{ name: "xs", value: "222" }
	]));
	const appState = await makeGetAppState(file)();
	assert.deepStrictEqual(appState.map((c) => [c.key, c.value]), [["c_user", "111"], ["xs", "222"]]);
	assert.ok(!("name" in appState[0]), "name field is deleted after mapping");
});

test("getAppStateToLogin: cookie string format (x-referer filtered out)", async () => {
	const file = writeAccount("account.txt", "c_user=111; xs=222; x-referer=https://example.com; sb=555");
	const appState = await makeGetAppState(file)();
	assert.deepStrictEqual(appState.map((c) => [c.key, c.value]), [["c_user", "111"], ["xs", "222"], ["sb", "555"]]);
	for (const cookie of appState) {
		assert.strictEqual(cookie.domain, "facebook.com");
		assert.strictEqual(cookie.hostOnly, true, "cookie-string cookies are hostOnly");
	}
});

test("getAppStateToLogin: Netscape cookie file format", async () => {
	const file = writeAccount("account.txt", [
		"# Netscape HTTP Cookie File",
		".facebook.com\tTRUE\t/\tTRUE\t1893456000\tc_user\t111",
		".facebook.com\tTRUE\t/\tTRUE\t1893456000\txs\t222"
	].join("\n"));
	const appState = await makeGetAppState(file)();
	assert.deepStrictEqual(appState.map((c) => [c.key, c.value]), [["c_user", "111"], ["xs", "222"]]);
});

test("getAppStateToLogin: comment lines (#) are stripped before parsing", async () => {
	const file = writeAccount("account.txt",
		"# Goat-Bot-V2 account file — COOKIE-ONLY login.\n# Paste your session below.\n"
		+ JSON.stringify(FAKE_COOKIES) + "\n# trailing comment\n");
	const appState = await makeGetAppState(file)();
	assert.strictEqual(appState.length, 5);
	assert.strictEqual(appState[0].key, "c_user");
});

test("getAppStateToLogin: EAAAA token calls getFbstate and returns its cookies", async () => {
	const seen = [];
	const fakeGetFbstate = async (token) => {
		seen.push(token);
		return FAKE_COOKIES;
	};
	const file = writeAccount("account.txt", "EAAAAFAKETOKEN123");
	const appState = await makeGetAppState(file, fakeGetFbstate)();
	assert.deepStrictEqual(seen, ["EAAAAFAKETOKEN123"], "the token is passed to getFbstate");
	assert.deepStrictEqual(appState, FAKE_COOKIES);
});

test("getAppStateToLogin: EAAAA token error exits 1 (TOKEN_ERROR path)", async () => {
	const fakeGetFbstate = async () => { throw new Error("Token is invalid"); };
	const file = writeAccount("account.txt", "EAAAAFAKETOKEN123");
	await assert.rejects(makeGetAppState(file, fakeGetFbstate)(), assertExit1);
	assert.ok(logCapture.lines.some((l) => l.message.includes("login.tokenError")),
		"token error is logged before exit");
});

// ---------------------------------------------------------------------------
// getAppStateToLogin: missing / malformed account handling
// ---------------------------------------------------------------------------

test("getAppStateToLogin: missing account file is auto-created, then exits 1 cleanly (no crash)", async () => {
	const missing = path.join(tmpDir, "account.txt"); // never created
	await assert.rejects(makeGetAppState(missing)(), assertExit1);
	assert.ok(fs.existsSync(missing), "account.txt was auto-created from the embedded template");
	assert.strictEqual(fs.readFileSync(missing, "utf8"), accountTemplate, "created file matches the embedded template");
	assert.ok(logCapture.lines.some((l) => l.message.includes("created") && l.message.includes("Paste your Facebook session cookies")),
		"created-file message (paste cookies + restart) is logged before exit");
});

test("getAppStateToLogin: malformed content (not JSON/string/Netscape) exits 1", async () => {
	const file = writeAccount("account.txt", "this is not a session at all!!!");
	await assert.rejects(makeGetAppState(file)(), assertExit1);
});

test("getAppStateToLogin: JSON array without key/name fields exits 1", async () => {
	const file = writeAccount("account.txt", JSON.stringify([{ foo: "bar" }, { baz: 1 }]));
	await assert.rejects(makeGetAppState(file)(), assertExit1);
});

test("getAppStateToLogin: JSON object (not an array) exits 1, does not crash", async () => {
	const file = writeAccount("account.txt", JSON.stringify({ c_user: "111" }));
	await assert.rejects(makeGetAppState(file)(), assertExit1);
});

test("getAppStateToLogin: empty file exits 1", async () => {
	const file = writeAccount("account.txt", "");
	await assert.rejects(makeGetAppState(file)(), assertExit1);
});

// ---------------------------------------------------------------------------
// getFbstate.js (EAAAA leg, real source, fake axios)
// ---------------------------------------------------------------------------

test("getFbstate: valid token returns session cookies with name mapped to key", async () => {
	const calls = [];
	const fakeAxios = async (config) => {
		calls.push(config);
		if (config.url === "https://graph.facebook.com/app") {
			assert.strictEqual(config.params.access_token, "EAAAAFAKE");
			return { data: { id: "6628568379" } };
		}
		if (config.url === "https://api.facebook.com/method/auth.getSessionforApp") {
			assert.strictEqual(config.params.new_app_id, "6628568379");
			assert.strictEqual(config.params.generate_session_cookies, "1");
			return { data: { session_cookies: [
				{ name: "c_user", value: "111" },
				{ name: "xs", value: "222" }
			] } };
		}
		throw new Error(`unexpected axios call to ${config.url}`);
	};
	const getFbstate = loadGetFbstate(fakeAxios);
	const cookies = await getFbstate("EAAAAFAKE");
	assert.strictEqual(calls.length, 2, "app lookup then session fetch");
	assert.deepStrictEqual(cookies, [
		{ key: "c_user", value: "111" },
		{ key: "xs", value: "222" }
	]);
});

test("getFbstate: app lookup error throws 'Token is invalid'", async () => {
	const fakeAxios = async () => ({ data: { error: { message: "bad token" } } });
	const getFbstate = loadGetFbstate(fakeAxios);
	await assert.rejects(getFbstate("EAAAABAD"), (err) => {
		assert.strictEqual(err.message, "Token is invalid");
		return true;
	});
});

test("getFbstate: session error_code throws 'Token is invalid'", async () => {
	const fakeAxios = async (config) => {
		if (config.url === "https://graph.facebook.com/app") return { data: { id: "1" } };
		return { data: { error_code: 190, error_msg: "invalid token" } };
	};
	const getFbstate = loadGetFbstate(fakeAxios);
	await assert.rejects(getFbstate("EAAAABAD"), (err) => {
		assert.strictEqual(err.message, "Token is invalid");
		return true;
	});
});

test("getFbstate: response without session_cookies throws 'Token is invalid' (fixed: used to resolve undefined and crash startBot)", async () => {
	const fakeAxios = async (config) => {
		if (config.url === "https://graph.facebook.com/app") return { data: { id: "1" } };
		return { data: {} }; // no error_code, no session_cookies
	};
	const getFbstate = loadGetFbstate(fakeAxios);
	await assert.rejects(getFbstate("EAAAAFAKE"), (err) => {
		assert.strictEqual(err.message, "Token is invalid: Facebook returned no session cookies");
		return true;
	});
});
