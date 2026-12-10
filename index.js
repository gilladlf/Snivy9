/**
 * @author Ariyan
 * ! The source code is maintained by Ariyan. Thank you for using
 * ! Official source code: https://github.com/mahimxudirvai-blip/Ariyan-Goat2
 * ! If you do not download the source code from the above address, you are using an unknown version and at risk of having your account hacked
 *
 * English:
 * ! Please do not change the below code, it is very important for the project.
 * It is my motivation to maintain and develop the project for free.
 * ! If you change it, you will be banned forever
 * Thank you for using
 *
 * Vietnamese:
 * ! Vui lòng không thay đổi mã bên dưới, nó rất quan trọng đối với dự án.
 * Nó là động lực để tôi duy trì và phát triển dự án miễn phí.
 * ! Nếu thay đổi nó, bạn sẽ bị cấm vĩnh viễn
 * Cảm ơn bạn đã sử dụng
 */

// Launcher: one process runs the bot (Goat.js) and the E2EE bridge
// (e2ee-bridge/server.js) together. `node index.js` / `pm2 start index.js`
// is the only command needed. The bridge starts only when its .env exists;
// without it the bot runs alone (groups work, E2EE inbox does not).

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const log = require("./logger/log.js");
const { readEnvValue } = require("./bot/envFile.js");

const BRIDGE_DIR = path.join(__dirname, "e2ee-bridge");
const BRIDGE_ENV = path.join(BRIDGE_DIR, ".env");

let botChild = null;
let bridgeChild = null;
let shuttingDown = false;
// Bridge auto-restart: if the bridge server itself crashes (not the browser
// — the driver already restarts Chromium), bring it back with a short
// delay. Capped at 5 restarts in 10 minutes, then it stays down until the
// launcher restarts (a crashing bridge must not spin forever).
let bridgeRestarts = [];

function startBridge() {
	if (!fs.existsSync(path.join(BRIDGE_DIR, "server.js")) || !fs.existsSync(BRIDGE_ENV)) {
		log.info("E2EE bridge not configured — bot runs without inbox support.");
		return;
	}
	// The bot reads the bridge key from the environment; take it from the
	// bridge's own .env so no manual export is needed.
	if (!process.env.E2EE_BRIDGE_API_KEY) {
		const key = readEnvValue(BRIDGE_ENV, "BRIDGE_API_KEY");
		if (key)
			process.env.E2EE_BRIDGE_API_KEY = key;
	}
	bridgeChild = spawn("node", ["server.js"], {
		cwd: BRIDGE_DIR,
		stdio: "inherit"
	});
	bridgeChild.on("close", (code) => {
		log.info("E2EE bridge stopped with code:", code);
		bridgeChild = null;
		if (shuttingDown)
			return;
		const now = Date.now();
		bridgeRestarts = bridgeRestarts.filter((t) => now - t < 10 * 60 * 1000);
		if (bridgeRestarts.length >= 5) {
			log.info("E2EE bridge crashed 5 times in 10 minutes — not restarting (restart the launcher to try again).");
			return;
		}
		bridgeRestarts.push(now);
		log.info("E2EE bridge restarting in 5s…");
		setTimeout(() => {
			if (!shuttingDown && !bridgeChild)
				startBridge();
		}, 5000).unref();
	});
}

function shutdown(code) {
	shuttingDown = true;
	const children = [botChild, bridgeChild].filter(Boolean);
	botChild = null;
	bridgeChild = null;
	if (children.length === 0)
		return process.exit(code);
	const pending = new Set(children);
	const done = (child) => {
		pending.delete(child);
		if (pending.size === 0)
			process.exit(code);
	};
	for (const child of children) {
		child.once("close", () => done(child));
		try {
			child.kill("SIGTERM");
		}
		catch {
			done(child);
		}
	}
	setTimeout(() => {
		for (const child of children) {
			try {
				child.kill("SIGKILL");
			}
			catch { /* already dead */ }
		}
		process.exit(code);
	}, 5000).unref();
}

function startProject() {
	botChild = spawn("node", ["Goat.js"], {
		cwd: __dirname,
		stdio: "inherit",
		shell: true
	});

	botChild.on("close", (code) => {
		botChild = null;
		log.info("Project stopped with code:", code);
		if (code === 2) {
			log.info("Project", "Restarting...");
			startProject();
		}
		else {
			shutdown(code ?? 0);
		}
	});
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

startBridge();
startProject();
