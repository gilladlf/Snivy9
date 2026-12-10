"use strict";
// page-bot/server.js — entry point for the Facebook Page transport.
//
//   PAGE_ACCESS_TOKEN=... PAGE_VERIFY_TOKEN=... APP_SECRET=... PORT=8084 \
//     node page-bot/server.js
//
// Run from anywhere: the process chdirs to the repo root (the command
// loader resolves scripts/ and languages/ from process.cwd()). Config comes
// ONLY from the environment — see page-bot/.env.example and README.md.

const path = require("path");
process.chdir(path.resolve(__dirname, ".."));

const { loadConfig } = require("./config.js");
const { bootPageBot } = require("./boot.js");
const { createWebhookServer } = require("./webhook.js");
const log = require("../logger/log.js");

async function main() {
	let config;
	try {
		config = loadConfig(process.env);
	} catch (err) {
		log.error("PAGEBOT", err.message);
		process.exit(1);
	}

	let booted;
	try {
		booted = await bootPageBot({ pageAccessToken: config.pageAccessToken });
	} catch (err) {
		log.error("PAGEBOT", `Boot failed: ${err.message}`);
		process.exit(1);
	}

	const server = createWebhookServer({
		verifyToken: config.verifyToken,
		appSecret: config.appSecret,
		dispatch: booted.dispatch,
		onPageId: (id) => booted.api.setPageId(id),
		getStatus: () => ({
			pageId: booted.pageId,
			pageName: booted.pageName,
			commands: booted.commandCount,
			eventCommands: booted.eventCommandCount,
			uptimeSeconds: Math.floor(process.uptime()),
			// Webhook transport: there is no MQTT listener here — the
			// Page bot receives events over the Messenger webhook and
			// sends via the Graph Send API.
			mqtt: { transport: "webhook", listener: false }
		}),
		logger: {
			info: (...args) => log.info(...args),
			warn: (...args) => log.warn(...args),
			error: (...args) => log.error(...args)
		}
	});

	server.listen(config.port, () => {
		log.success(
			"PAGEBOT",
			`Page bot live — ${booted.pageName} (${booted.pageId}), ` +
			`${booted.commandCount} commands, webhook on :${config.port}/webhook`
		);
	});

	for (const signal of ["SIGINT", "SIGTERM"]) {
		process.on(signal, () => {
			log.info("PAGEBOT", `${signal} received — shutting down`);
			server.close(() => process.exit(0));
			setTimeout(() => process.exit(0), 5000).unref();
		});
	}
}

main().catch((err) => {
	log.error("PAGEBOT", (err && err.stack) || err);
	process.exit(1);
});
