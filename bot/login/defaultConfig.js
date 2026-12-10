"use strict";
// bot/login/defaultConfig.js
//
// Embedded default config.json — config.json SHIPS in the repo (with the
// owner's UID pre-filled as master/adminBot/devUsers); the bot only
// auto-creates it from this default if the file is missing (Goat.js).
//
// PLACEHOLDERS, NOT SECRETS: "${MONGO_URI}" and "${E2EE_BRIDGE_API_KEY}"
// are plain string values expanded from the environment at their use sites
// (like before) — never put a real key or URI in this file. midjourney.apiKey,
// telegram.botToken and discordHook.webhookUrl default to "".
//
// This module has zero dependencies so tests can require it without stubs.
const fs = require("fs");

const defaultConfig = {
	"facebookAccount": {
		"userAgent": "Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
		"i_user": "",
		"proxy": {},
	},
	"antiInbox": false,
	"language": "en",
	"nickNameBot": "গেসুকে 😈",
	"prefix": "-",
	"noPrefix": true,
	"adminOnly": {
		"enable": false,
		"ignoreCommand": []
	},
	"adminBot": ["YOUR_FACEBOOK_USER_ID"],
	"master": ["YOUR_FACEBOOK_USER_ID"],
	"DEV": ["YOUR_FACEBOOK_USER_ID"],
	"premiumUsers": [],
	"devUsers": ["YOUR_FACEBOOK_USER_ID"],
	"whiteListMode": {
		"enable": false,
		"whiteListIds": [],
	},
	"whiteListModeThread": {
		"enable": false,
		"whiteListThreadIds": [],
	},
	"database": {
		"type": "json",
		"uriMongodb": "${MONGO_URI}",
		"autoSyncWhenStart": false,
		"autoRefreshThreadInfoFirstTime": true,
	},
	"timeZone": "Asia/Dhaka",
	"dashBoard": {
		"enable": true,
		"expireVerifyCode": 300000,
		"port": 5000
	},
	"serverUptime": {
		"enable": false,
		"port": 5000,
		"socket": {
			"enable": true,
			"channelName": "uptime",
			"verifyToken": ""
		}
	},
	"spamProtection": {
		"commandThreshold": 8,
		"timeWindow": 10,
		"banDuration": 24,
	},
	"autoRestart": {
		"time": null,
	},
	"autoUptime": {
		"enable": true,
		"timeInterval": 180,
		"url": "",
	},
	"autoLoadScripts": {
		"enable": false,
		"ignoreCmds": "",
		"ignoreEvents": "",
	},
	"autoRefreshFbstate": true,
	"autoReloginWhenChangeAccount": false,
	"autoRestartWhenListenMqttError": false,
	"restartListenMqtt": {
		"enable": true,
		"timeRestart": 3600000,
		"delayAfterStopListening": 2000,
		"logNoti": true,
	},
	"notiWhenListenMqttError": {
		"telegram": {
			"enable": false,
			"botToken": "",
			"chatId": "",
			"note": "Can send notifications to many chatId, separate by comma or space, example: \"123456789 987654321\" (without backslash)"
		},
		"discordHook": {
			"enable": false,
			"webhookUrl": "",
			"note": "Can send notifications to many webhookUrl, separate by comma or space, example: \"https://discord.com/api/webhooks/123456789/123456789 https://discord.com/api/webhooks/987654321/987654321\" (without backslash)"
		}
	},
	"hideNotiMessage": {
		"commandNotFound": false,
		"adminOnly": false,
		"threadBanned": false,
		"userBanned": false,
		"needRoleToUseCmd": false,
		"needRoleToUseCmdOnReply": false,
		"needRoleToUseCmdOnReaction": false
	},
	"logEvents": {
		"disableAll": true,
		"message": true,
		"message_reaction": true,
		"message_unsend": true,
		"message_reply": true,
		"event": true,
		"read_receipt": false,
		"typ": false,
		"presence": false
	},
	"typingIndicator": {
		"enable": false,
		"maxDuration": 4000,
	},
	"replyDelay": {
		"enabled": false,
		"minMs": 800,
		"maxMs": 3000,
	},
	"optionsFca": {
		"online": true,
		"selfListen": false,
		"selfListenEvent": true,
		"listenEvents": true,
		"listenTyping": true,
		"updatePresence": false,
		"autoMarkDelivery": false,
		"autoMarkRead": true,
		"autoReconnect": true,
		"forceLogin": true,
		"simulateTyping": true,
		"randomUserAgent": false,
		"persona": "desktop",
		"stealthMode": true,
		"maxConcurrentRequests": 5,
		"maxRequestsPerMinute": 50,
		"requestCooldownMs": 60000,
		"errorCacheTtlMs": 300000,
	},
	"midjourney": {
		"apiUrl": "http://127.0.0.1:8080",
		"fallbackApiUrl": "http://127.0.0.1:8080",
		"apiKey": ""
	},
	"pastebin": {
		"apiUrl": "http://127.0.0.1:8084"
	},
	"catbox": {
		"apiUrl": "http://127.0.0.1:8082"
	},
	"lunart": {
		"apiUrl": "http://127.0.0.1:8085"
	},
	"lunartEdit": {
		"apiUrl": "http://127.0.0.1:8086"
	},
	"e2eeBridge": {
		"enabled": true,
		"baseUrl": "http://127.0.0.1:8083",
		"pollIntervalMs": 500,
		"apiKey": "${E2EE_BRIDGE_API_KEY}",
	}
};

/** Deep clone of the default config (callers must not mutate the shared object). */
function getDefaultConfig() {
	return JSON.parse(JSON.stringify(defaultConfig));
}

/**
 * Create config.json from the embedded default if it does not exist.
 * The file is written with tab indentation, exactly like the old tracked
 * config.json, so a diff against it is empty.
 * @returns {boolean} true when the file was created, false when it already existed.
 */
function ensureConfigFile(dirConfig) {
	if (fs.existsSync(dirConfig))
		return false;
	fs.writeFileSync(dirConfig, JSON.stringify(defaultConfig, null, "\t"));
	return true;
}

module.exports = { defaultConfig, getDefaultConfig, ensureConfigFile };
