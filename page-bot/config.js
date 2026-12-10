"use strict";
// page-bot/config.js — environment-only configuration for the Page transport.
// No secrets are ever logged, and no .env file is read: set real values in
// the process environment (export / pm2 env / systemd). See .env.example.

const REQUIRED_VARS = ["PAGE_ACCESS_TOKEN", "PAGE_VERIFY_TOKEN", "APP_SECRET"];
const DEFAULT_PORT = 8084;

function loadConfig(env = process.env) {
	const missing = REQUIRED_VARS.filter((key) => !env[key] || !String(env[key]).trim());
	if (missing.length > 0) {
		throw new Error(
			`page-bot: missing required environment variable(s): ${missing.join(", ")} — ` +
			`see page-bot/.env.example and page-bot/README.md for setup steps`
		);
	}

	let port = DEFAULT_PORT;
	const portRaw = env.PORT;
	if (portRaw !== undefined && String(portRaw).trim() !== "") {
		port = Number(portRaw);
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			throw new Error(`page-bot: PORT must be an integer between 1 and 65535, got "${portRaw}"`);
		}
	}

	return {
		pageAccessToken: String(env.PAGE_ACCESS_TOKEN).trim(),
		verifyToken: String(env.PAGE_VERIFY_TOKEN).trim(),
		appSecret: String(env.APP_SECRET).trim(),
		port
	};
}

module.exports = { loadConfig, REQUIRED_VARS, DEFAULT_PORT };
