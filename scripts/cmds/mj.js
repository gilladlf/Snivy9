"use strict";

/**
 * `mj` — Midjourney image generation via the trueai-mj-api service.
 * Ported from the working Instagram bot (~/workspace/ig-bot-ica/commands/mj.js).
 *
 *   -mj <prompt>         generate a 2x2 grid (4 images)
 *   -mj --niji <prompt>  same, but with Niji (Midjourney's anime/manga
 *                        model, v7). The flag can sit anywhere in the
 *                        args; iOS autocorrect turns "--" into an em-dash
 *                        (—) or en-dash (–), so all dash forms count.
 *   reply U1-U4          get that single image from the grid (reply to
 *                        the grid message; 30 min session, only the
 *                        person who generated the grid can pick).
 *
 * The grid goes out with the caption "Midjourney Image Generated"
 * ("Niji Image Generated" for --niji) above the image, plus a
 * "U1 | U2 | U3 | U4" pick line and a short hint that replying U1-U4
 * gets a single image.
 *
 * The API (trueai-mj-api, VPS primary, Railway fallback) proxies
 * TrueAI's free Midjourney guest endpoint; a generation takes ~2 min
 * in RELAX mode. The bot submits first (fail fast on a dead primary,
 * retrying the SUBMIT once on the fallback) and then polls the
 * submitted task — it never re-submits mid-generation.
 *
 * Config (config.json `midjourney` section, or env vars — never a
 * hardcoded key):
 *   MJ_API_URL            primary API base (default: the Fly VPS)
 *   MJ_API_URL_FALLBACK   fallback API base (default: Railway)
 *   MJ_API_KEY            API key (no default — the command refuses
 *                         to run without one, like the IG version)
 *
 * Messenger differences from the IG version (see PORT_NOTES.md):
 * - No sharp in this repo, so the webp grid is sent as-is (Messenger
 *   accepts it); if the grid won't send, the 4 singles go out as
 *   attachments in one message instead of a composited collage.
 * - U1-U4 picks must REPLY to the grid message — GoatBot only routes
 *   quoted replies to onReply, so the IG bare "U1" (no quote) does
 *   not work here.
 * - The handler only sets the countDown cooldown AFTER onStart
 *   returns, so a per-user in-flight guard stops double-submits
 *   during the ~2 min generation.
 */

const axios = require("axios");

const DEFAULT_MJ_API_URL = "http://137.66.3.77:8080";
const DEFAULT_MJ_API_URL_FALLBACK = "https://trueai-mj-api-production.up.railway.app";
// Submit answers in seconds (one TrueAI call + rotation retries); a hung
// primary must fail fast here, not burn a long blocking wait.
const SUBMIT_TIMEOUT_MS = 120 * 1000;
// Poll budget after a successful submit — spent in 120s /wait rounds.
const POLL_DEADLINE_MS = 540 * 1000;
const WAIT_ROUND_S = 120;
const WAIT_TIMEOUT_MS = (WAIT_ROUND_S + 30) * 1000;
const IMAGE_TIMEOUT_MS = 30000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PROMPT_CHARS = 2000; // the API server rejects longer prompts
const SESSION_TTL_MS = 30 * 60 * 1000; // U1-U4 picks stay live 30 minutes

// Users with a generation in flight — the handler's countDown only
// applies AFTER onStart returns, so without this a user could stack
// several 2-minute generations (and double-spend quota) at once.
const generating = new Set();

/** Bare-text inputs the grid handler accepts. */
function isMjPick(body) {
	return /^u[1-4]$/i.test(String(body || "").trim());
}

/**
 * The --niji flag, in any dash form: iOS autocorrect turns "--" into an
 * em-dash (—) or en-dash (–) when typing, so "--niji", "—niji" and
 * "–niji" must all switch to Niji mode.
 */
function isNijiFlag(token) {
	return /^(--|—|–)niji$/i.test(String(token || "").trim());
}

function messageIDOf(result) {
	if (!result || typeof result !== "object") return null;
	return result.messageID || result.message_id || result.id || null;
}

/** Best-effort reaction on the command message (never fails the command). */
async function setReaction(message, emoji, messageID) {
	try {
		if (message && typeof message.reaction === "function")
			await message.reaction(emoji, messageID);
	} catch (_) { /* reactions are best-effort */ }
}

/**
 * Stream an image URL as a Messenger attachment. Uses the bot's
 * global.utils.getStreamFromURL when available (it names the stream
 * from the content-type); falls back to a plain axios stream.
 */
async function streamFromURL(url) {
	const fn = global.utils && global.utils.getStreamFromURL;
	if (typeof fn === "function") return fn(url);
	const response = await axios.get(url, {
		responseType: "stream",
		timeout: IMAGE_TIMEOUT_MS,
		maxContentLength: MAX_IMAGE_BYTES
	});
	const contentType = String(response.headers && response.headers["content-type"] || "").toLowerCase();
	const ext = contentType.includes("png") ? ".png"
		: contentType.includes("webp") ? ".webp"
		: contentType.includes("gif") ? ".gif" : ".jpg";
	response.data.path = "mj_image" + ext;
	return response.data;
}

/** Submit a generation without waiting: a dead primary fails fast here. */
async function submitOn(baseUrl, prompt, apiKey, botType) {
	const headers = { "x-api-key": apiKey, "Content-Type": "application/json" };
	const { data } = await axios.post(`${baseUrl}/v1/generate`,
		{ prompt, wait: false, ...(botType ? { botType } : {}) },
		{ headers, timeout: SUBMIT_TIMEOUT_MS });
	return data;
}

/**
 * Poll one submitted task until it finishes (or the deadline passes).
 * A dropped /wait connection re-checks the task once and keeps polling —
 * it NEVER re-submits, so a mid-generation blip cannot double-spend
 * quota or restart the queue wait. A re-check failure means the API is
 * really gone, so it throws (fail fast, don't burn the deadline).
 */
async function pollUntilDone(baseUrl, task, apiKey) {
	const headers = { "x-api-key": apiKey };
	const deadline = Date.now() + POLL_DEADLINE_MS;
	while (task && task.status === "processing" && Date.now() < deadline) {
		const remainingS = Math.max(1, Math.min(WAIT_ROUND_S, Math.ceil((deadline - Date.now()) / 1000)));
		try {
			const waited = await axios.get(
				`${baseUrl}/v1/tasks/${encodeURIComponent(task.id)}/wait?timeout=${remainingS}`,
				{ headers, timeout: WAIT_TIMEOUT_MS });
			task = waited.data;
		}
		catch (error) {
			if (error.response) throw error;
			const current = await axios.get(
				`${baseUrl}/v1/tasks/${encodeURIComponent(task.id)}`,
				{ headers, timeout: 30000 });
			task = current.data;
		}
	}
	return task;
}

/**
 * Generate via the API: submit first (fail fast on a dead primary,
 * retrying the SUBMIT once on the fallback URL), then poll the
 * submitted task until it finishes. A 4xx/5xx from the primary is a
 * real answer, not an outage, so it does NOT retry.
 */
async function generate(prompt, { apiUrl, fallbackApiUrl, apiKey, botType }) {
	let baseUrl = apiUrl;
	let task;
	try {
		task = await submitOn(baseUrl, prompt, apiKey, botType);
	}
	catch (error) {
		if (error.response || !fallbackApiUrl || fallbackApiUrl === apiUrl) throw error;
		console.warn(`[MJ] primary API unreachable (${baseUrl}), retrying submit on fallback ${fallbackApiUrl}`);
		baseUrl = fallbackApiUrl;
		task = await submitOn(baseUrl, prompt, apiKey, botType);
	}
	if (!task || !task.id || task.status !== "processing") return task;
	return pollUntilDone(baseUrl, task, apiKey);
}

/**
 * Resolve the API endpoint: config.json `midjourney` section first,
 * then env vars, then the defaults (VPS primary, Railway fallback).
 * No API key is ever defaulted — without one the command refuses
 * to run (same as the IG version).
 */
function resolveApiConfig() {
	const mj = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.midjourney) || {};
	const apiUrl = String(mj.apiUrl || process.env.MJ_API_URL || DEFAULT_MJ_API_URL).replace(/\/$/, "");
	const apiKey = mj.apiKey || process.env.MJ_API_KEY || "";
	let fallbackApiUrl = String(mj.fallbackApiUrl || process.env.MJ_API_URL_FALLBACK || "").replace(/\/$/, "");
	if (!fallbackApiUrl && apiUrl !== DEFAULT_MJ_API_URL_FALLBACK)
		fallbackApiUrl = DEFAULT_MJ_API_URL_FALLBACK;
	if (!fallbackApiUrl || fallbackApiUrl === apiUrl) fallbackApiUrl = "";
	return { apiUrl, fallbackApiUrl: fallbackApiUrl || null, apiKey };
}

/**
 * Send the finished grid. 1) the grid image as-is (webp is fine for
 * Messenger); 2) if that fails, the 4 singles as attachments in one
 * message; 3) last resort, the grid URL as plain text. Returns the
 * sent-message info (or throws if nothing could be sent at all).
 */
async function sendGrid(message, task, singles, caption) {
	try {
		const stream = await streamFromURL(task.imageUrl);
		return await message.reply({ body: caption, attachment: stream });
	}
	catch (error) {
		console.warn("[MJ] grid send failed, trying the 4 singles:", error && error.message);
	}
	if (Array.isArray(singles) && singles.length >= 4) {
		try {
			const streams = (await Promise.all(
				singles.map(u => streamFromURL(u).catch(() => null))
			)).filter(Boolean);
			if (streams.length >= 4)
				return await message.reply({ body: caption, attachment: streams });
			console.warn(`[MJ] only ${streams.length}/4 singles downloaded, falling back to the grid URL`);
		}
		catch (error) {
			console.warn("[MJ] singles send failed, falling back to the grid URL:", error && error.message);
		}
	}
	return await message.reply(`${caption}\n${task.imageUrl}`);
}

module.exports = {
	config: {
		name: "mj",
		version: "1.0.0",
		author: "Ariyan",
		countDown: 60,
		role: 0,
		shortDescription: "Generate a Midjourney image grid — reply U1-U4 for a single image",
		longDescription: "Generate images with Midjourney (via the TrueAI API). Sends a 2x2 grid; reply U1-U4 to the grid to get one single image. Use --niji for the anime/manga model. Takes about 2 minutes per generation.",
		category: "image",
		guide: {
			en: "{pn} [--niji] <prompt>"
				+ "\nGenerate a Midjourney 2x2 image grid. Reply U1-U4 to the grid to get a single image (30 min, only you can pick)."
				+ "\n• {pn} a castle in the clouds at sunset"
				+ "\n• {pn} --niji a cute anime girl with fox ears"
		}
	},

	onStart: async function ({ api, args, event, message, commandName }) {
		// --niji anywhere in the args switches to Niji (anime); without
		// it the normal Midjourney mode runs. The flag never reaches
		// the prompt or TrueAI. iOS turns "--" into —/–, so all dash
		// forms count (see isNijiFlag).
		const isNiji = args.some(isNijiFlag);
		const prompt = args.filter(a => !isNijiFlag(a)).join(" ").trim();
		if (!prompt)
			return message.reply("🎨 Usage: -mj [--niji] <prompt>\nExample: -mj --niji a cute anime girl with fox ears");
		if (prompt.length > MAX_PROMPT_CHARS)
			return message.reply(`❌ That prompt is too long (${prompt.length}/${MAX_PROMPT_CHARS} characters) — shorten it and try again.`);
		const botType = isNiji ? "NIJI_JOURNEY" : null;
		const caption = isNiji ? "Niji Image Generated" : "Midjourney Image Generated";
		const { apiUrl, fallbackApiUrl, apiKey } = resolveApiConfig();
		if (!apiKey)
			return message.reply("❌ Midjourney isn't set up yet (MJ_API_KEY missing) — ask the admin to set it.");

		const senderID = String(event.senderID);
		if (generating.has(senderID))
			return message.reply("⏳ You already have a generation running — wait for it to finish first.");
		generating.add(senderID);
		try {
			await setReaction(message, "⏳", event.messageID);
			await message.reply("generating Image...");
			let task;
			try {
				task = await generate(prompt, { apiUrl, fallbackApiUrl, apiKey, botType });
			}
			catch (error) {
				console.error("[MJ] generate failed:", error && error.message);
				await setReaction(message, "❌", event.messageID);
				if (error.response && error.response.status === 429)
					return message.reply("⏳ Midjourney is busy right now — try again in a minute.");
				if (error.response && error.response.status === 401)
					return message.reply("❌ Midjourney isn't set up correctly (bad API key) — ask the admin to check it.");
				return message.reply("❌ Couldn't reach the Midjourney service — try again in a bit.");
			}
			if (!task || task.status !== "completed" || !task.imageUrl) {
				const status = (task && task.status) || "failed";
				await setReaction(message, "❌", event.messageID);
				if (status === "processing")
					return message.reply("⏳ Still generating — the queue is slow right now. Try again in a few minutes.");
				return message.reply(`❌ Generation ${status} — try again with a different prompt.`);
			}

			// The image is ready: the hourglass becomes a tick, then the grid goes out.
			await setReaction(message, "✅", event.messageID);

			const singles = Array.isArray(task.images) ? task.images.slice(0, 4) : [];
			const fullCaption = singles.length >= 4
				? `${caption}\nU1 | U2 | U3 | U4\nReply U1-U4 to get a single image (30 min, only you can pick).`
				: caption;
			let sent;
			try {
				sent = await sendGrid(message, task, singles, fullCaption);
			}
			catch (error) {
				console.error("[MJ] grid send failed:", error && error.message);
				await setReaction(message, "❌", event.messageID);
				return message.reply("❌ The image was generated but couldn't be sent — try again.");
			}

			// Arm U1-U4 picks on the grid (only when the 4 singles are known).
			const sentID = messageIDOf(sent);
			if (sentID && singles.length >= 4) {
				global.GoatBot.onReply.set(sentID, {
					commandName: commandName || this.config.name,
					messageID: sentID,
					author: event.senderID,
					images: singles,
					createdAt: Date.now()
				});
			}
		}
		finally {
			generating.delete(senderID);
		}
	},

	onReply: async function ({ event, message, Reply }) {
		try {
			if (!Reply) return message.reply("Session expired. Please run the command again.");
			const body = String(event.body || "").trim();
			// The handler answers ONLY genuine picks (U1-U4).
			// Anything else is silent and the session stays armed.
			if (!isMjPick(body)) return;
			if (Date.now() - (Reply.createdAt || 0) > SESSION_TTL_MS) {
				if (typeof Reply.delete === "function") Reply.delete();
				return message.reply("⌛ This grid has expired — run -mj again.");
			}
			if (String(event.senderID) !== String(Reply.author))
				return message.reply("Only the person who generated this grid can pick — run -mj yourself.");
			const n = Number(body.slice(1));
			const images = Array.isArray(Reply.images) ? Reply.images : [];
			if (n < 1 || n > images.length)
				return message.reply(`Pick U1–U${images.length}.`);
			try {
				const stream = await streamFromURL(images[n - 1]);
				await message.reply({ body: `U${n}`, attachment: stream });
			}
			catch (error) {
				console.warn("[MJ] single send failed, sending the raw URL:", error && error.message);
				await message.reply(`U${n}: ${images[n - 1]}`);
			}
			// Sliding window, like the IG version: each pick refreshes the 30 min.
			Reply.createdAt = Date.now();
		}
		catch (error) {
			console.error("[MJ] onReply failed:", error && error.message);
			try { await message.reply("❌ Couldn't send this image — try another one."); } catch (_) { /* already failing */ }
		}
	},

	_internal: { generate, resolveApiConfig, streamFromURL, DEFAULT_MJ_API_URL, DEFAULT_MJ_API_URL_FALLBACK, SESSION_TTL_MS, isMjPick, isNijiFlag }
};
