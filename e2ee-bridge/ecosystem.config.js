'use strict';

// pm2 config for running the messenger-e2ee-bridge STANDALONE (without the
// bot). Use this only when the bridge should run on its own — e.g. testing,
// or running the bridge on a different machine from the bot.
//
// Normal setup: do NOT use this file. The bot's launcher (index.js) spawns
// the bridge as a child process when e2ee-bridge/.env exists, and `pm2
// start index.js --name goat2` runs both together. Running this file AND
// the launcher at the same time binds port 8083 twice (EADDRINUSE) — pick
// one or the other.
//
// Standalone use:
//   cd e2ee-bridge
//   cp .env.example .env   # fill in BRIDGE_API_KEY (and BRIDGE_PIN for auto-unlock)
//   pm2 start ecosystem.config.js
//   pm2 save
//   curl -s http://127.0.0.1:8083/health; echo

module.exports = {
	apps: [{
		name: 'messenger-e2ee-bridge',
		script: 'server.js',
		cwd: __dirname,
		autorestart: true,
		max_memory_restart: '1G',
		// The bridge reads its own .env (BRIDGE_API_KEY, BRIDGE_PIN, ...).
		// No secrets are set here.
		env: {
			NODE_ENV: 'production'
		}
	}]
};
