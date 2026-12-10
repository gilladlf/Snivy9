"use strict";

/**
 * `catbox` — upload an image/file to Catbox and get a link.
 *
 *   -catbox (reply to an image/file)   upload the replied-to attachment
 *   -catbox <image URL>                upload the image at that URL
 *
 * Sends the attachment URL (or the direct URL) to the self-hosted
 * Catbox API (port 8082), which uploads it to Catbox and replies with
 * the files.catbox.moe link. No auth — the API runs on the same
 * machine as the bot and is not exposed publicly.
 *
 * Replaces the old version (2026-12-08), which fetched its API base
 * from a third-party GitHub file (mahmudx7/HINATA baseApiUrl.json,
 * dead — 404) and was author-locked. This version talks only to the
 * self-hosted Catbox API.
 *
 * Config (config.json `catbox` section, or env var — never a secret):
 *   CATBOX_API_URL   API base (default: http://127.0.0.1:8082)
 */

const axios = require("axios");

const DEFAULT_CATBOX_API_URL = "http://127.0.0.1:8082";
const UPLOAD_TIMEOUT_MS = 60000;

/**
 * Resolve the API endpoint: config.json `catbox` section first,
 * then env var, then the local default.
 */
function resolveApiUrl() {
	const cfg = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.catbox) || {};
	return String(cfg.apiUrl || process.env.CATBOX_API_URL || DEFAULT_CATBOX_API_URL).replace(/\/$/, "");
}

/** Is this string a direct http(s) URL? */
function isHttpUrl(value) {
	return /^https?:\/\//i.test(String(value || "").trim());
}

/**
 * URL to upload: the first replied-to attachment's URL, or a direct
 * http(s) URL given as the first arg. Returns "" when there is nothing.
 */
function extractUrl(args, event) {
	if (event && event.messageReply && Array.isArray(event.messageReply.attachments)
		&& event.messageReply.attachments.length) {
		const first = event.messageReply.attachments[0];
		if (first && first.url) return String(first.url);
	}
	const arg = String((args && args[0]) || "").trim();
	if (isHttpUrl(arg)) return arg;
	return "";
}

/** POST {url} to the Catbox API, return the files.catbox.moe link. */
async function uploadUrl(url) {
	const baseUrl = resolveApiUrl();
	const { data } = await axios.post(`${baseUrl}/v1/upload-url`, { url }, { timeout: UPLOAD_TIMEOUT_MS });
	if (!data || !data.url) throw new Error("Catbox API returned no URL");
	return data.url;
}

module.exports = {
	config: {
		name: "catbox",
		aliases: ["cb"],
		version: "1.0.0",
		author: "Ariyan",
		countDown: 10,
		role: 0,
		shortDescription: "Upload an image/file to Catbox and get a link",
		longDescription: "Uploads a replied-to image/file attachment (or a direct image URL) to Catbox via the self-hosted Catbox API and replies with the files.catbox.moe link.",
		category: "image",
		guide: {
			en: "{pn} (reply to an image/file)"
				+ "\nUpload an image or file to Catbox and get a link. Reply to an image/file with {pn}, or give a direct image URL."
				+ "\n• {pn} https://example.com/image.jpg"
		}
	},

	onStart: async function ({ args, event, message }) {
		const url = extractUrl(args, event);
		if (!url)
			return message.reply("📦 Usage: -catbox (reply to an image/file)\nExample: -catbox https://example.com/image.jpg\nReply to an image or file with -catbox, or give a direct image URL.");
		try {
			const catboxUrl = await uploadUrl(url);
			await message.reply(`📦 Uploaded:\n${catboxUrl}`);
		}
		catch (error) {
			console.error("[CATBOX] upload failed:", error && error.message);
			await message.reply("❌ Couldn't upload to Catbox — the Catbox service may be down. Try again in a bit.");
		}
	},

	_internal: { resolveApiUrl, extractUrl, uploadUrl, isHttpUrl, DEFAULT_CATBOX_API_URL }
};
