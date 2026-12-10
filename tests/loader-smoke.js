// tests/loader-smoke.js
//
// Loader smoke test — every kept command, event, and handler module must
// LOAD (require without throwing) and export the expected shape. Runs
// WITHOUT node_modules, using tests/helpers/stub-deps.js (heavy/native and
// third-party deps are stubbed; no network is ever touched).
//
// Usage (from the repo root):
//   node tests/loader-smoke.js
// Exit 0 when everything loads, 1 otherwise. Also mimics the real loader's
// duplicate-name / duplicate-alias checks (loadScripts.js throws on those).
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");

// Stubs MUST install before any bot module is required.
const { installStubs, withUnrefedTimers, STUBS } = require("./helpers/stub-deps");
installStubs();
// dashboard/app.js needs body-parser, which the shared stubs don't cover.
STUBS["body-parser"] = {
	json: () => (_req, _res, next) => next(),
	urlencoded: () => (_req, _res, next) => next()
};
const { setupGlobals } = require("./helpers/globals");
setupGlobals({ useRealUtils: true });
// bot/login/login.js statSyncs global.client.dirAccount at require time.
// At real boot Goat.js sets it to <root>/account.txt; the tree ships no
// account file (it is auto-created on first run), so point at a temp file
// that exists — this test checks that modules LOAD, not that a session exists.
const tmpAccountDir = fs.mkdtempSync(path.join(os.tmpdir(), "goat-loader-smoke-"));
const tmpAccount = path.join(tmpAccountDir, "account.txt");
fs.writeFileSync(tmpAccount, "# loader-smoke placeholder — no real session\n");
global.client.dirAccount = tmpAccount;

const failures = [];
const warnings = [];
let checked = 0;

function listJs(dir) {
	return fs.readdirSync(dir)
		.filter((f) => f.endsWith(".js") && !f.endsWith(".eg.js"))
		.sort();
}

function checkCommand(file) {
	const rel = `scripts/cmds/${file}`;
	checked++;
	let mod;
	try {
		mod = withUnrefedTimers(() => require(path.join(ROOT, "scripts/cmds", file)));
	} catch (err) {
		failures.push(`${rel}: require threw: ${err && err.message}`);
		return null;
	}
	if (!mod || typeof mod !== "object") {
		failures.push(`${rel}: module did not export an object`);
		return null;
	}
	const name = mod.config && mod.config.name;
	if (!name || typeof name !== "string") {
		failures.push(`${rel}: missing config.name`);
		return null;
	}
	const handlers = ["onStart", "onChat", "onReply", "onReaction", "onEvent", "onFirstChat"]
		.filter((h) => typeof mod[h] === "function");
	if (handlers.length === 0) {
		warnings.push(`${rel}: command "${name}" has no handler function (onStart/onChat/...)`);
	}
	return { name, aliases: mod.config.aliases || [], file };
}

function checkEvent(file) {
	const rel = `scripts/events/${file}`;
	checked++;
	let mod;
	try {
		mod = withUnrefedTimers(() => require(path.join(ROOT, "scripts/events", file)));
	} catch (err) {
		failures.push(`${rel}: require threw: ${err && err.message}`);
		return;
	}
	if (!mod || typeof mod !== "object" || !mod.config || typeof mod.config.name !== "string") {
		failures.push(`${rel}: missing config.name`);
		return;
	}
	if (typeof mod.onStart !== "function" && typeof mod.onEvent !== "function" && typeof mod.onAnyEvent !== "function") {
		warnings.push(`${rel}: event "${mod.config.name}" has no handler function`);
	}
}

function checkModule(rel) {
	checked++;
	try {
		withUnrefedTimers(() => require(path.join(ROOT, rel)));
	} catch (err) {
		failures.push(`${rel}: require threw: ${err && err.message}`);
	}
}

// Commands (+ duplicate name/alias check, like the real loader).
const seenNames = new Map();
const seenAliases = new Map();
for (const file of listJs(path.join(ROOT, "scripts/cmds"))) {
	const cmd = checkCommand(file);
	if (!cmd) continue;
	const lower = cmd.name.toLowerCase();
	if (seenNames.has(lower)) {
		failures.push(`scripts/cmds/${file}: duplicate command name "${cmd.name}" (also in ${seenNames.get(lower)})`);
	} else {
		seenNames.set(lower, file);
	}
	for (const alias of cmd.aliases) {
		const a = String(alias).toLowerCase();
		if (seenAliases.has(a)) {
			failures.push(`scripts/cmds/${file}: duplicate alias "${alias}" (also in ${seenAliases.get(a)})`);
		} else {
			seenAliases.set(a, file);
		}
	}
}

// Events.
for (const file of listJs(path.join(ROOT, "scripts/events"))) {
	checkEvent(file);
}

// Handlers + login loader + lib entry points.
// NOTE: bot/login/login.js is deliberately NOT required here — it calls
// startBot() at module scope (bottom of the file), so requiring it starts
// the real login flow. Its load is covered by the boot test instead
// (TEST_REPORT.md §8) and its syntax by the node --check sweep.
for (const rel of [
	"bot/handler/handlerAction.js",
	"bot/handler/handlerEvents.js",
	"bot/handler/handlerCheckData.js",
	"bot/login/loadScripts.js",
	"bot/login/handlerWhenListenHasError.js",
	"bot/login/multiAccountManager.js",
	"func/arrayIndex.js",
	"Ariyan/src/apis/isE2EEThread.js",
	"Ariyan/src/apis/listenMqtt.js",
	"Ariyan/src/apis/mqttDeltaValue.js",
	"Ariyan/src/apis/sendMessage.js",
	"Ariyan/src/apis/getThreadInfo.js",
	"Ariyan/src/apis/getThreadList.js",
	"Ariyan/src/utils/antiSuspension.js",
	"database/controller/index.js",
	"dashboard/app.js"
]) {
	checkModule(rel);
}

console.log(`loader-smoke: checked=${checked} commands=${seenNames.size} failures=${failures.length} warnings=${warnings.length}`);
for (const w of warnings) console.log(`  WARN ${w}`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
