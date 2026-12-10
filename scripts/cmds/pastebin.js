"use strict";

/**
 * `pastebin` — create a paste and get a shareable link.
 *
 *   -pastebin <text>   paste the given text
 *   reply to a message with -pastebin   paste the replied-to message's text
 *
 * Posts the text to the self-hosted Pastebin API (port 8081) and replies
 * with the paste URL. No auth — the API runs on the same machine as the
 * bot and is not exposed publicly.
 *
 * Config (config.json `pastebin` section, or env var — never a secret):
 *   PASTEBIN_API_URL   API base (default: http://127.0.0.1:8081)
 */

const axios = require("axios");

const DEFAULT_PASTEBIN_API_URL = "http://127.0.0.1:8081";
const PASTE_TIMEOUT_MS = 15000;

/**
 * Resolve the API endpoint: config.json `pastebin` section first,
 * then env var, then the local default.
 */
function resolveApiUrl() {
	const cfg = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.pastebin) || {};
	return String(cfg.apiUrl || process.env.PASTEBIN_API_URL || DEFAULT_PASTEBIN_API_URL).replace(/\/$/, "");
}

/** Text to paste: the args, or the replied-to message's body. */
function extractText(args, event) {
	const fromArgs = args.join(" ").trim();
	if (fromArgs) return fromArgs;
	if (event && event.messageReply && event.messageReply.body)
		return String(event.messageReply.body).trim();
	return "";
}

/** POST {text} to the Pastebin API, return the paste URL. */
async function createPaste(text) {
	const baseUrl = resolveApiUrl();
	const { data } = await axios.post(`${baseUrl}/v1/paste`, { text }, { timeout: PASTE_TIMEOUT_MS });
	if (!data || !data.url) throw new Error("Pastebin API returned no URL");
	return data.url;
}

module.exports = {
	config: {
		name: "pastebin",
		aliases: ["paste"],
		version: "1.0.0",
		author: "Ariyan",
		countDown: 5,
		role: 0,
		shortDescription: "Create a paste — share text as a link",
		longDescription: "Posts text to the self-hosted Pastebin API and replies with the paste URL. Give the text after the command, or reply to a message containing text.",
		category: "utility",
		guide: {
			en: "{pn} <text>"
				+ "\nCreate a paste and get a shareable link. Give the text after the command, or reply to a message with {pn} to paste its text."
				+ "\n• {pn} hello world"
				+ "\n• reply to a message with {pn} to paste its text"
		}
	},

	onStart: async function ({ args, event, message }) {
		const text = extractText(args, event);
		if (!text)
			return message.reply("📋 Usage: -pastebin <text>\nExample: -pastebin hello world\nOr reply to a message with -pastebin to paste its text.");
		try {
			const url = await createPaste(text);
			await message.reply(`📋 Paste created:\n${url}`);
		}
		catch (error) {
			console.error("[PASTEBIN] create failed:", error && error.message);
			await message.reply("❌ Couldn't create the paste — the Pastebin service may be down. Try again in a bit.");
		}
	},

	_internal: { resolveApiUrl, extractText, createPaste, DEFAULT_PASTEBIN_API_URL }
};
