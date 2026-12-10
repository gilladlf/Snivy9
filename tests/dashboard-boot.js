// tests/dashboard-boot.js
//
// Dashboard boot test — proves the dashboard server starts and answers HTTP.
// Requires REAL node_modules (run from a checkout after `npm install`,
// e.g. a scratch copy — never install node_modules in the deliverable tree).
// Uses a mocked FCA api + mocked data stores; no Facebook connection, no DB.
//
// Usage:
//   PORT=18099 node tests/dashboard-boot.js
// Exit 0 when the server answers HTTP, 1 otherwise.
"use strict";

const http = require("http");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT || 18099);
process.env.PORT = String(PORT);

// No config.json ships in the tree (auto-created on first run) — build the
// boot config from the same embedded default Goat.js uses.
const { getDefaultConfig } = require(path.join(ROOT, "bot/login/defaultConfig.js"));

// Minimal globals the dashboard reads at boot (mirrors Goat.js).
global.GoatBot = {
	config: getDefaultConfig(),
	configCommands: require(path.join(ROOT, "configCommands.json")),
	botID: "999"
};
global.GoatBot.config.dashBoard = global.GoatBot.config.dashBoard || {};
global.GoatBot.config.dashBoard.port = PORT;
global.GoatBot.config.serverUptime = global.GoatBot.config.serverUptime || {};
global.GoatBot.config.serverUptime.socket = { enable: false };
global.db = {
	threadModel: {}, userModel: {}, dashBoardModel: {},
	threadsData: { getAll: async () => [] },
	usersData: { getAll: async () => [] },
	dashBoardData: { get: async () => null, create: async () => ({}) }
};
global.client = { dirConfig: path.join(ROOT, "config.json") };
// dashboard/app.js registers app.get("/uptime", global.responseUptimeCurrent).
// At real boot login.js sets that global (bot/login/login.js top); here a
// dummy handler stands in — this test checks the server boots, not uptime.
global.responseUptimeCurrent = (_req, res) => res.send("uptime");
global.responseUptimeSuccess = global.responseUptimeCurrent;
global.responseUptimeError = (_req, res) => res.status(500).send("error");
global.utils = require(path.join(ROOT, "utils.js"));

const mockApi = { getCurrentUserID: () => "999" };

(async () => {
	const startDashboard = require(path.join(ROOT, "dashboard/app.js"));
	await startDashboard(mockApi);
	// Probe /health (plain JSON, no auth/DB). The / route renders pages
	// that need real session + DB state, which this mocked boot lacks.
	await new Promise((resolve, reject) => {
		const req = http.get(`http://127.0.0.1:${PORT}/health`, (res) => {
			console.log(`dashboard-boot: GET /health -> HTTP ${res.statusCode}`);
			res.resume();
			res.on("end", resolve);
		});
		req.on("error", reject);
		req.setTimeout(10000, () => reject(new Error("HTTP request timed out")));
	});
	console.log("dashboard-boot: OK — server answers HTTP");
	process.exit(0);
})().catch((err) => {
	console.error("dashboard-boot: FAILED —", err && err.stack || err);
	process.exit(1);
});
