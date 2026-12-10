"use strict";

/**
 * `pinterest` — search Pinterest and browse results like the
 * Pinterest mobile feed (dark mode): a 2-column masonry collage,
 * black background, rounded corners, one white number badge per
 * image — the same canvas collage the Instagram bot uses
 * (~/workspace/ig-bot-ica/commands/pinterest.js).
 *
 *   -pinterest <query>   search, show page 1 (6 images)
 *   reply "next"         next page (6 more images)
 *   reply "prev"         previous page
 *   reply <number 1-6>   get that image full-size
 *
 * No API key: the search reads Pinterest's public mobile search page
 * (pinterest.com/search/pins/?q=<query>&rs=typed) with a mobile Safari
 * user-agent — the desktop page is a JS shell with no pins in it, the
 * mobile page server-renders <link rel="preload"> image srcsets for
 * ~20-25 pins (verified live 2026-11-14, HTTP 200 from a datacenter IP).
 * Pins are grouped by image hash across sizes (236x/474x/736x/originals);
 * a hash only counts as a pin if it has a 236x variant, which filters out
 * the CSS asset (originals-only) and 60x60 thumbnails. The old
 * BaseSearchResource endpoint is DEAD (HTTP 403) — never use it.
 *
 * Why "maximum" still stops at ~22 for the exact query: one page load
 * only ever carries ~22 real pins, and true page-2 pagination is not
 * available without an account — the page embeds a nextBookmark token,
 * but the resource endpoint that consumes it is dead, and passing the
 * token as a ?bookmark= page parameter is ignored (verified live
 * 2026-12-08: the same 22 pins came back, 0 new). So after the exact
 * query, the search fans out to Pinterest's OWN related searches shown
 * on that same result page ("cute cat pics", "cute cat wallpaper", …),
 * merges them and dedupes by image — and if that is still short of the
 * 200-pin cap, it fans out one more level (related searches of a related
 * page). That is how a search reaches ~200 pins. Gathering them takes a
 * while (up to ~30-60s of page fetches). Honest labelling: page 1 is
 * always the exact query; later pages can include closely related pins,
 * not strictly page 2 of the same query.
 *
 * Collage: built with sharp (already a dependency of this repo —
 * mj2 uses it for upscaling). Thumbnails are the 474x variant; the
 * single-image send uses 736x. A failed thumbnail download skips that
 * slot and the rest are renumbered — the command never crashes on a
 * bad image. If the collage build fails, the page falls back to
 * sending the 6 thumbnails as individual attachments.
 *
 * Picks must REPLY to a page message — GoatBot only routes quoted
 * replies to onReply, so the IG bare "1" / "next" (no quote) does
 * not work here. Every page message stays pickable on its own.
 *
 * NOTE: this file supersedes the old scripts/cmds/pin.js (deleted
 * 2026-11-21), which searched Pinterest through a third-party ngrok
 * API (https://egret-driving-cattle.ngrok-free.app/api/pin) — ephemeral
 * and MITM-able. The old `pin` alias is kept here so `-pin <query>`
 * keeps working.
 */

const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const PINTEREST_SEARCH_URL = "https://www.pinterest.com/search/pins/";
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const PAGE_SIZE = 6;
const MAX_RESULTS = 200;
const SESSION_TTL_MS = 10 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 10000;
const IMAGE_TIMEOUT_MS = 30000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// Bare-text inputs a page handler accepts (number / next / prev).
// Anything else is ignored silently so plain chat is never hijacked.
function isPinPick(body) {
	const text = String(body || "").trim().toLowerCase();
	return /^\d+$/.test(text) || text === "next" || text === "n" ||
		text === "prev" || text === "back" || text === "previous";
}

function messageIDOf(result) {
	if (!result || typeof result !== "object") return null;
	return result.messageID || result.message_id || result.id || null;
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
		headers: { "User-Agent": MOBILE_UA },
		timeout: IMAGE_TIMEOUT_MS,
		maxContentLength: MAX_IMAGE_BYTES
	});
	const contentType = String(response.headers && response.headers["content-type"] || "").toLowerCase();
	const ext = contentType.includes("png") ? ".png"
		: contentType.includes("webp") ? ".webp"
		: contentType.includes("gif") ? ".gif" : ".jpg";
	response.data.path = "pin_image" + ext;
	return response.data;
}

/**
 * Pull pin results out of a Pinterest mobile search page. Groups the
 * i.pinimg.com URLs by image hash (same image, several sizes) and keeps
 * document order. A hash counts as a pin when it has a 236x, 474x or
 * 736x variant — that drops the CSS asset (originals-only) and the
 * 60x60 thumbnails. Accepting 474x/736x as well as 236x catches pins
 * the page only preloaded at a larger size.
 * Returns [{ thumb, full }] (thumb 474x for the collage, full 736x for
 * the single-image send), at most MAX_RESULTS.
 */
function parsePinResults(html) {
	const text = String(html || "").replace(/\\\//g, "/");
	const re = /https:\/\/i\.pinimg\.com\/([a-z0-9]+)\/([0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]+\.(?:jpg|jpeg|png|webp))/gi;
	const byHash = new Map();
	for (const match of text.matchAll(re)) {
		const size = match[1].toLowerCase();
		const hash = match[2];
		if (!byHash.has(hash)) byHash.set(hash, {});
		byHash.get(hash)[size] = match[0];
	}
	const results = [];
	for (const sizes of byHash.values()) {
		if (!sizes["236x"] && !sizes["474x"] && !sizes["736x"]) continue; // not a pin image
		const thumb = sizes["474x"] || sizes["236x"] || sizes["736x"];
		const full = sizes["736x"] || sizes["originals"] || sizes["474x"] || sizes["236x"];
		results.push({ thumb, full });
		if (results.length >= MAX_RESULTS) break;
	}
	return results;
}

// Pinterest's own related searches for a query, read off the result
// page itself ("search_query" in the one-bar GUIDE modules). The page
// lists ~9 of them in relevance order. The original query is excluded
// and duplicates are dropped; at most MAX_RELATED_QUERIES are kept so
// a fan-out never turns into a dozen page fetches.
const MAX_RELATED_QUERIES = 9;
const MAX_TOTAL_PAGES = 16; // total page fetches incl. exact + level-2
const SEARCH_BUDGET_MS = 60000; // wall-clock budget for the whole fan-out

function extractRelatedQueries(html, query) {
	const text = String(html || "").replace(/\\\//g, "/");
	const seen = new Set([String(query || "").trim().toLowerCase()]);
	const out = [];
	for (const match of text.matchAll(/"search_query"\s*:\s*"([^"]+)"/g)) {
		const q = match[1].trim();
		const key = q.toLowerCase();
		if (!q || seen.has(key)) continue;
		seen.add(key);
		out.push(q);
		if (out.length >= MAX_RELATED_QUERIES) break;
	}
	return out;
}

/**
 * Search Pinterest: the exact query first, then Pinterest's own related
 * searches from that page, merged and deduped by image URL until
 * MAX_RESULTS (200). If the first level is still short, it fans out one
 * more level — the related searches of a related page — until the cap,
 * the 60s budget, or MAX_TOTAL_PAGES is hit. A related page that fails
 * to load is skipped — the exact-query results already in hand are
 * never lost because of it. Gathering ~200 pins takes a while (up to
 * ~30-60s of page fetches); page 1 is always the exact query.
 */
async function searchPinterest(query) {
	const startedAt = Date.now();
	const seen = new Set(); // image URLs already added
	const tried = new Set([String(query || "").trim().toLowerCase()]);
	const results = [];
	let pagesFetched = 0;
	const addAll = (list) => {
		for (const item of list) {
			if (seen.has(item.full)) continue;
			seen.add(item.full);
			results.push(item);
			if (results.length >= MAX_RESULTS) break;
		}
	};
	const fetchPage = async (q) => {
		const url = `${PINTEREST_SEARCH_URL}?q=${encodeURIComponent(q)}&rs=typed`;
		const response = await axios.get(url, {
			headers: { "User-Agent": MOBILE_UA, "Accept-Language": "en-US,en;q=0.9" },
			timeout: SEARCH_TIMEOUT_MS,
			maxContentLength: 10 * 1024 * 1024
		});
		return response.data;
	};
	const budgetLeft = () => Date.now() - startedAt < SEARCH_BUDGET_MS;
	const canFetch = () => results.length < MAX_RESULTS && budgetLeft() && pagesFetched < MAX_TOTAL_PAGES;

	// Exact query first.
	const mainHtml = await fetchPage(query);
	pagesFetched++;
	addAll(parsePinResults(mainHtml));
	if (!canFetch()) return results;

	// Queue of { q, level }. Level 1 = related of the exact query;
	// level 2 = related of a level-1 page. Level-2 queries do not
	// spawn further, so the fan-out stays bounded.
	const queue = extractRelatedQueries(mainHtml, query).map((q) => ({ q, level: 1 }));
	while (queue.length > 0 && canFetch()) {
		const { q, level } = queue.shift();
		const key = String(q).trim().toLowerCase();
		if (!q || tried.has(key)) continue;
		tried.add(key);
		let html;
		try {
			html = await fetchPage(q);
		}
		catch (_) {
			continue; // One dead related page never kills the search.
		}
		pagesFetched++;
		addAll(parsePinResults(html));
		if (level === 1 && canFetch()) {
			for (const next of extractRelatedQueries(html, q)) {
				const nk = String(next).trim().toLowerCase();
				if (!next || tried.has(nk)) continue;
				if (queue.some((item) => item.q.toLowerCase() === nk)) continue;
				queue.push({ q: next, level: 2 });
			}
		}
	}
	return results;
}

// --- Canvas collage (ported from the IG bot) ---

const THUMB_TIMEOUT_MS = 15000;
const MAX_THUMB_BYTES = 5 * 1024 * 1024;
const MIN_THUMB_BYTES = 256; // a real 474x thumb is 30-60KB; this only filters empty/error bodies

const CANVAS_W = 1080;
const MARGIN = 16;
const GAP = 12;
const RADIUS = 20;
const COLS = 2;
const COL_W = Math.floor((CANVAS_W - MARGIN * 2 - GAP * (COLS - 1)) / COLS); // 518
const MAX_CELL_H = Math.floor(COL_W * 1.5); // cap ultra-tall pins so a page stays phone-shaped
const BADGE_R = 30;
const BADGE_PAD = 16;
const JPEG_QUALITY = 88;

// App-chrome layout (matches the Pinterest mobile feed, dark mode):
// header = white "P" badge + bold white wordmark, "+" and chat icons
// top-right; bottom = floating dark nav pill (home / search / profile).
const HEADER_H = 190;
const LOGO_R = 62;
const LOGO_CX = MARGIN + 28 + LOGO_R; // 106
const LOGO_CY = 36 + LOGO_R; // 98
const LOGO_P_SIZE = 68;
const WORDMARK_H = 82;
const WORDMARK_X = LOGO_CX + LOGO_R + 20; // 188
const PLUS_CX = 898;
const CHAT_CX = 1006;
const HEADER_ICON_CY = LOGO_CY;
const BOTTOM_PAD = 70;
const NAV_W = 470;
const NAV_H = 118;
const NAV_BOTTOM = 36;
const NAV_FILL = "#262626";
const ASSETS_DIR = path.join(__dirname, "assets");

// 3x5 pixel font for the number badges — no font files needed.
const DIGITS = {
	"0": ["111", "101", "101", "101", "111"],
	"1": ["010", "110", "010", "010", "111"],
	"2": ["111", "001", "111", "100", "111"],
	"3": ["111", "001", "111", "001", "111"],
	"4": ["101", "101", "111", "001", "001"],
	"5": ["111", "100", "111", "001", "111"],
	"6": ["111", "100", "111", "101", "111"],
	"7": ["111", "001", "010", "010", "010"],
	"8": ["111", "101", "111", "101", "111"],
	"9": ["111", "101", "111", "001", "111"]
};

// Test hook: lets tests inject the real sharp (the test harness stubs
// the "sharp" module name). Production always uses require("sharp").
let sharpOverride = null;

/** Download one thumbnail; returns null on any failure (never throws). */
async function downloadThumb(url) {
	try {
		const response = await axios.get(url, {
			responseType: "arraybuffer",
			headers: { "User-Agent": MOBILE_UA },
			timeout: THUMB_TIMEOUT_MS,
			maxContentLength: MAX_THUMB_BYTES
		});
		const bytes = Buffer.from(response.data);
		const contentType = String(response.headers?.["content-type"] || "").toLowerCase();
		if (contentType && !contentType.includes("image/")) return null;
		if (bytes.length < MIN_THUMB_BYTES) return null;
		return bytes;
	}
	catch (_) {
		return null;
	}
}

function digitRects(digit, cx, cy, px) {
	const rows = DIGITS[String(digit)] || DIGITS["0"];
	const w = 3 * px;
	const h = 5 * px;
	const x0 = cx - w / 2;
	const y0 = cy - h / 2;
	let out = "";
	rows.forEach((row, r) => {
		[...row].forEach((bit, c) => {
			if (bit === "1") out += `<rect x="${x0 + c * px}" y="${y0 + r * px}" width="${px}" height="${px}" fill="#000"/>`;
		});
	});
	return out;
}

/**
 * Build the Pinterest-style masonry collage: 2 columns, images at their
 * own aspect ratios (tall pins capped), greedy shortest-column placement,
 * black background, rounded corners, white circle + black number badge
 * top-left of each image.
 * Returns { buffer, width, height, kept } — `kept` is the list of input
 * indexes that made it into the collage, so the caller can renumber its
 * items to match (a corrupt image is skipped, never fatal).
 */
async function buildCollage(buffers) {
	let sharp = sharpOverride;
	if (!sharp) {
		try {
			sharp = require("sharp");
		}
		catch (error) {
			throw new Error("image tools not installed (sharp missing): " + (error && error.message || error));
		}
	}
	// 1. Resize each image to column width, round its corners.
	const cells = [];
	const kept = [];
	for (let idx = 0; idx < buffers.length; idx++) {
		const input = buffers[idx];
		try {
			const meta = await sharp(input).metadata();
			if (!meta.width || !meta.height) continue;
			const h = Math.min(Math.round(COL_W * meta.height / meta.width), MAX_CELL_H);
			const resized = await sharp(input).resize(COL_W, h, { fit: "cover" }).toBuffer();
			const mask = Buffer.from(`<svg width="${COL_W}" height="${h}"><rect x="0" y="0" width="${COL_W}" height="${h}" rx="${RADIUS}" ry="${RADIUS}" fill="#fff"/></svg>`);
			const rounded = await sharp(resized).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
			cells.push({ buf: rounded, h });
			kept.push(idx);
		}
		catch (_) {
			// One corrupt image must not kill the collage — skip its slot.
		}
	}
	if (!cells.length) throw new Error("no usable images for the collage");
	// 2. Masonry: each image goes to the currently shorter column.
	const colH = new Array(COLS).fill(0);
	const placed = [];
	cells.forEach((cell, i) => {
		let col = 0;
		for (let c = 1; c < COLS; c++) if (colH[c] < colH[col]) col = c;
		const x = MARGIN + col * (COL_W + GAP);
		const y = HEADER_H + colH[col];
		placed.push({ ...cell, x, y, num: i + 1 });
		colH[col] += cell.h + GAP;
	});
	const canvasH = HEADER_H + Math.max(...colH) - GAP + BOTTOM_PAD;
	// 3. Overlay: number badges + app chrome (header icons, nav pill).
	// The badge circle, header icons and nav pill are plain SVG shapes
	// (no fonts); the "P" and the wordmark come from bundled assets.
	let chrome = "";
	// Header: white badge circle (the black "P" is composited on top).
	chrome += `<circle cx="${LOGO_CX}" cy="${LOGO_CY}" r="${LOGO_R}" fill="#fff"/>`;
	// "+" icon (two rounded bars).
	chrome += `<rect x="${PLUS_CX - 28}" y="${HEADER_ICON_CY - 4}" width="56" height="8" rx="4" fill="#fff"/>`;
	chrome += `<rect x="${PLUS_CX - 4}" y="${HEADER_ICON_CY - 28}" width="8" height="56" rx="4" fill="#fff"/>`;
	// Chat bubble + 3 dots + red notification dot.
	chrome += `<circle cx="${CHAT_CX}" cy="${HEADER_ICON_CY}" r="30" fill="none" stroke="#fff" stroke-width="6.5"/>`;
	for (const dx of [-15, 0, 15]) chrome += `<circle cx="${CHAT_CX + dx}" cy="${HEADER_ICON_CY}" r="4.5" fill="#fff"/>`;
	chrome += `<circle cx="${CHAT_CX + 26}" cy="${HEADER_ICON_CY - 27}" r="9" fill="#e60023"/>`;
	// Bottom floating nav pill: home / search / profile.
	const navX = Math.floor((CANVAS_W - NAV_W) / 2);
	const navY = canvasH - NAV_BOTTOM - NAV_H;
	const navCY = navY + Math.floor(NAV_H / 2);
	chrome += `<rect x="${navX}" y="${navY}" width="${NAV_W}" height="${NAV_H}" rx="${Math.floor(NAV_H / 2)}" fill="${NAV_FILL}"/>`;
	const navIcons = [navX + Math.floor(NAV_W / 6), navX + Math.floor(NAV_W / 2), navX + Math.floor(NAV_W * 5 / 6)];
	// Home: filled house.
	chrome += `<path d="M ${navIcons[0]} ${navCY - 26} L ${navIcons[0] + 26} ${navCY - 2} L ${navIcons[0] + 26} ${navCY + 20} Q ${navIcons[0] + 26} ${navCY + 26} ${navIcons[0] + 20} ${navCY + 26} L ${navIcons[0] - 20} ${navCY + 26} Q ${navIcons[0] - 26} ${navCY + 26} ${navIcons[0] - 26} ${navCY + 20} L ${navIcons[0] - 26} ${navCY - 2} Z" fill="#fff" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>`;
	// Search: magnifier.
	chrome += `<circle cx="${navIcons[1]}" cy="${navCY - 4}" r="17" fill="none" stroke="#fff" stroke-width="6"/>`;
	chrome += `<line x1="${navIcons[1] + 12}" y1="${navCY + 8}" x2="${navIcons[1] + 24}" y2="${navCY + 20}" stroke="#fff" stroke-width="6" stroke-linecap="round"/>`;
	// Profile: head + shoulders.
	chrome += `<circle cx="${navIcons[2]}" cy="${navCY - 13}" r="10.5" fill="none" stroke="#fff" stroke-width="5.5"/>`;
	chrome += `<path d="M ${navIcons[2] - 20} ${navCY + 24} C ${navIcons[2] - 20} ${navCY + 6} ${navIcons[2] - 10} ${navCY + 2} ${navIcons[2]} ${navCY + 2} C ${navIcons[2] + 10} ${navCY + 2} ${navIcons[2] + 20} ${navCY + 6} ${navIcons[2] + 20} ${navCY + 24}" fill="none" stroke="#fff" stroke-width="5.5" stroke-linecap="round"/>`;
	// Number badges: white circle + black pixel digit, top-left of each cell.
	for (const p of placed) {
		const cx = p.x + BADGE_PAD + BADGE_R;
		const cy = p.y + BADGE_PAD + BADGE_R;
		chrome += `<circle cx="${cx}" cy="${cy}" r="${BADGE_R}" fill="#fff"/>`;
		chrome += digitRects(p.num, cx, cy, 7);
	}
	const overlay = Buffer.from(`<svg width="${CANVAS_W}" height="${canvasH}" xmlns="http://www.w3.org/2000/svg">${chrome}</svg>`);
	const layers = placed.map(p => ({ input: p.buf, left: p.x, top: p.y }));
	layers.push({ input: overlay, left: 0, top: 0 });
	// Bundled logo assets (missing asset = that layer is skipped, never fatal).
	try {
		const pPng = await sharp(fs.readFileSync(path.join(ASSETS_DIR, "pinterest-p.svg"))).resize(LOGO_P_SIZE, LOGO_P_SIZE).png().toBuffer();
		layers.push({ input: pPng, left: LOGO_CX - Math.floor(LOGO_P_SIZE / 2), top: LOGO_CY - Math.floor(LOGO_P_SIZE / 2) });
	}
	catch (error) { console.warn("[PINTEREST] logo badge asset missing, header without P:", error && error.message); }
	try {
		// Wordmark PNG is stored base64 (push-files only handles text).
		const wmBuf = Buffer.from(fs.readFileSync(path.join(ASSETS_DIR, "pinterest-wordmark.png.b64"), "utf8").replace(/\s+/g, ""), "base64");
		const wm = await sharp(wmBuf).resize({ height: WORDMARK_H }).png().toBuffer();
		layers.push({ input: wm, left: WORDMARK_X, top: LOGO_CY - Math.floor(WORDMARK_H / 2) });
	}
	catch (error) { console.warn("[PINTEREST] wordmark asset missing, header without wordmark:", error && error.message); }
	const buffer = await sharp({ create: { width: CANVAS_W, height: canvasH, channels: 3, background: "#000000" } })
		.composite(layers).jpeg({ quality: JPEG_QUALITY }).toBuffer();
	return { buffer, width: CANVAS_W, height: canvasH, kept };
}

function totalPages(session) {
	return Math.max(1, Math.ceil(session.results.length / PAGE_SIZE));
}

function hintText(session) {
	return `Reply 1-${session.items.length} for the full-size image, "next" for the next page, or "prev" to go back.`;
}

/**
 * Send the session's current page as a Pinterest mobile-feed collage
 * (2-column masonry, dark mode, number badges, app chrome). A
 * thumbnail that won't download is dropped and the rest are
 * renumbered — the command never crashes on a bad image. If the
 * collage build fails, falls back to sending the thumbnails as
 * individual attachments. Returns true when a page went out.
 */
async function sendPage(session, { message, commandName }) {
	const slice = session.results.slice(session.page * PAGE_SIZE, session.page * PAGE_SIZE + PAGE_SIZE);
	const thumbs = await Promise.all(slice.map(item => downloadThumb(item.thumb)));
	const items = [];
	const buffers = [];
	slice.forEach((item, i) => {
		if (thumbs[i]) { items.push(item); buffers.push(thumbs[i]); }
	});
	if (!items.length) {
		await message.reply("❌ Images didn't load — try again in a bit.");
		return false;
	}
	session.items = items;
	const caption = `📌 ${session.query} — page ${session.page + 1}/${totalPages(session)} (${session.results.length} images)\n${hintText(session)}`;

	// Try the canvas collage first; fall back to individual images.
	let collage = null;
	try {
		collage = await buildCollage(buffers);
		// A corrupt image is skipped inside buildCollage — drop it from
		// the page items too, so the numbers on the collage match the picks.
		session.items = items.filter((_, i) => collage.kept.includes(i));
	}
	catch (error) {
		console.warn("[PINTEREST] collage build failed, falling back to single images:", error && error.message);
	}

	let sent;
	try {
		if (collage) {
			const stream = Readable.from(collage.buffer);
			stream.path = "pinterest_collage.jpg";
			sent = await message.reply({ body: caption, attachment: stream });
		} else {
			const streams = await Promise.all(session.items.map(item => streamFromURL(item.thumb).catch(() => null)));
			const attachments = streams.filter(Boolean);
			if (!attachments.length) {
				await message.reply("❌ Images didn't load — try again in a bit.");
				return false;
			}
			sent = await message.reply({ body: caption, attachment: attachments });
		}
	}
	catch (error) {
		console.error("[PINTEREST] page send failed:", error && error.message);
		await message.reply("❌ Couldn't send the results — try again.");
		return false;
	}
	session.createdAt = Date.now();
	const sentID = messageIDOf(sent);
	if (sentID) {
		session.pageID = sentID;
		global.GoatBot.onReply.set(sentID, {
			commandName: commandName || "pinterest",
			messageID: sentID,
			author: session.senderID,
			query: session.query,
			results: session.results,
			page: session.page,
			items: session.items,
			createdAt: session.createdAt
		});
	}
	return true;
}

module.exports = {
	config: {
		name: "pinterest",
		aliases: ["pin"],
		version: "1.4.0",
		author: "Ariyan",
		countDown: 10,
		role: 0,
		shortDescription: "Search Pinterest — mobile-feed collage, reply a number for the full image",
		longDescription: "Search Pinterest with no API key (reads the public mobile search page). Shows a mobile-feed style masonry collage (dark mode, number badges) with 6 images per page, up to 60 images per search; reply with a number for the full-size image, \"next\" / \"prev\" to flip pages. Page 1 is your exact query — later pages also include Pinterest's own related searches for the same topic, because one page only carries ~22 pins. Sessions last 10 minutes and only the searcher can pick.",
		category: "image",
		guide: {
			en: "{pn} <query>"
				+ "\nSearch Pinterest and browse 6 images at a time. Reply with a number (1-6) for the full-size image, \"next\" for the next page, \"prev\" to go back."
				+ "\n• {pn} cute cats"
				+ "\n• {pn} anime wallpaper"
		}
	},

	onStart: async function ({ args, message, event, commandName }) {
		const query = args.join(" ").trim();
		if (!query) return message.reply("📌 Usage: -pinterest <query>\nExample: -pinterest cute cats");

		let processingMessage = null;
		try {
			processingMessage = await message.reply(`🔍 Finding "${query}" on Pinterest...`);
			let results;
			try {
				results = await searchPinterest(query);
			}
			catch (error) {
				console.error("[PINTEREST] search failed:", error && error.message);
				return message.reply("❌ Couldn't search Pinterest — try again in a bit.");
			}
			if (!results.length) return message.reply(`❌ No results found for "${query}".`);

			const session = {
				query,
				results,
				page: 0,
				senderID: event.senderID,
				items: [],
				createdAt: Date.now()
			};
			await sendPage(session, { message, commandName: commandName || this.config.name });
		}
		catch (error) {
			console.error("[PINTEREST] onStart failed:", error && error.message);
			try { await message.reply("❌ Something went wrong — try again."); } catch (_) { /* already failing */ }
		}
		finally {
			if (processingMessage) {
				try { await message.unsend(processingMessage.messageID); } catch (_) { /* best-effort */ }
			}
		}
	},

	onReply: async function ({ event, message, Reply, commandName }) {
		try {
			if (!Reply) return message.reply("Session expired. Please run the command again.");
			const body = String(event.body || "").trim().toLowerCase();
			// The handler answers ONLY genuine picks (number / next /
			// prev). Anything else is silent and the session stays armed.
			if (!isPinPick(body)) return;
			if (Date.now() - (Reply.createdAt || 0) > SESSION_TTL_MS) {
				if (typeof Reply.delete === "function") Reply.delete();
				return message.reply("⌛ This search has expired — run -pinterest again.");
			}
			if (String(event.senderID) !== String(Reply.author))
				return message.reply("Only the person who searched can pick — run -pinterest yourself.");

			const session = {
				query: Reply.query,
				results: Array.isArray(Reply.results) ? Reply.results : [],
				page: Reply.page || 0,
				senderID: Reply.author,
				items: Array.isArray(Reply.items) ? Reply.items : [],
				createdAt: Reply.createdAt
			};

			if (body === "next" || body === "n") {
				if ((session.page + 1) * PAGE_SIZE >= session.results.length)
					return message.reply(`That's the last page — ${session.results.length} images total.`);
				session.page++;
				const ok = await sendPage(session, { message, commandName: commandName || this.config.name });
				if (ok) Reply.createdAt = session.createdAt;
				return;
			}
			if (body === "prev" || body === "back" || body === "previous") {
				if (session.page === 0)
					return message.reply("You're already on the first page.");
				session.page--;
				const ok = await sendPage(session, { message, commandName: commandName || this.config.name });
				if (ok) Reply.createdAt = session.createdAt;
				return;
			}
			if (/^\d+$/.test(body)) {
				const n = Number(body);
				if (n >= 1 && n <= session.items.length) {
					try {
						const stream = await streamFromURL(session.items[n - 1].full);
						await message.reply({ body: `📌 ${session.query}`, attachment: stream });
					}
					catch (error) {
						console.warn("[PINTEREST] full image send failed, sending the raw URL:", error && error.message);
						await message.reply(`📌 ${session.query}\n${session.items[n - 1].full}`);
					}
					Reply.createdAt = Date.now();
					return;
				}
				return message.reply(`Pick a number between 1 and ${session.items.length}.`);
			}
		}
		catch (error) {
			console.error("[PINTEREST] onReply failed:", error && error.message);
			try { await message.reply("❌ Something went wrong — try again."); } catch (_) { /* already failing */ }
		}
	},

	_internal: { parsePinResults, searchPinterest, extractRelatedQueries, streamFromURL, downloadThumb, buildCollage, PAGE_SIZE, MAX_RESULTS, MAX_RELATED_QUERIES, SESSION_TTL_MS, isPinPick, _setSharp: (s) => { sharpOverride = s; } }
};
