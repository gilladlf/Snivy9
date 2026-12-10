"use strict";
// page-bot/webhook.js — zero-dependency webhook receiver (Node http).
//
// Routes:
//   GET  /webhook — Meta verification handshake (hub.mode / hub.verify_token
//                    / hub.challenge). Wrong token -> 403.
//   POST /webhook — event delivery. The raw body is HMAC-verified against
//                    X-Hub-Signature-256 (timing-safe) before parsing; bad
//                    signature -> 403. Non-"page" objects -> 404. Events are
//                    acknowledged with 200 immediately and dispatched async
//                    (Meta retries if we take >20s), deduplicated by event
//                    key so a retried delivery never double-runs a command.
//   GET  /health  — liveness probe: { status, transport, ...getStatus() }.
//
// Body limit is 1 MB — Meta webhook payloads are small; anything bigger is
// not a real delivery.

const http = require("http");
const crypto = require("crypto");
const { mapMessagingEvent, dedupeKey } = require("./mapper");
const { SeenCache } = require("./dedupe");

const MAX_BODY_BYTES = 1024 * 1024;

function verifySignature(rawBody, signatureHeader, appSecret) {
	if (!signatureHeader || typeof signatureHeader !== "string")
		return false;
	if (!signatureHeader.startsWith("sha256="))
		return false;
	const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
	const a = Buffer.from(signatureHeader, "utf8");
	const b = Buffer.from(expected, "utf8");
	if (a.length !== b.length)
		return false;
	return crypto.timingSafeEqual(a, b);
}

function verifyChallenge(query, verifyToken) {
	if (!query || query["hub.mode"] !== "subscribe")
		return null;
	if (query["hub.verify_token"] !== verifyToken)
		return null;
	return query["hub.challenge"] || null;
}

function createWebhookServer({ verifyToken, appSecret, dispatch, getStatus, onPageId, logger, seenCache }) {
	if (!verifyToken || !appSecret)
		throw new Error("createWebhookServer: verifyToken and appSecret are required");
	if (typeof dispatch !== "function")
		throw new Error("createWebhookServer: dispatch(event, rawMessaging) is required");
	const log = logger || { info: () => {}, warn: () => {}, error: () => {} };
	const seen = seenCache || new SeenCache();

	function send(res, status, body, contentType = "text/plain") {
		res.writeHead(status, { "Content-Type": contentType });
		res.end(body);
	}

	async function handlePost(req, res) {
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				send(res, 413, "Payload too large");
				return;
			}
			chunks.push(chunk);
		}
		const rawBody = Buffer.concat(chunks);
		if (!verifySignature(rawBody, req.headers["x-hub-signature-256"], appSecret)) {
			log.warn("WEBHOOK", "Rejected POST with invalid X-Hub-Signature-256");
			send(res, 403, "Invalid signature");
			return;
		}
		let body;
		try {
			body = JSON.parse(rawBody.toString("utf8"));
		} catch {
			send(res, 400, "Invalid JSON");
			return;
		}
		if (!body || body.object !== "page") {
			send(res, 404, "Not found");
			return;
		}

		// Acknowledge first, process after — Meta retries slow endpoints.
		send(res, 200, "EVENT_RECEIVED");
		for (const entry of body.entry || []) {
			if (entry && entry.id && typeof onPageId === "function") {
				try {
					onPageId(entry.id);
				} catch (err) {
					log.error("WEBHOOK", "onPageId failed", err);
				}
			}
			for (const messaging of (entry && entry.messaging) || []) {
				const key = dedupeKey(messaging);
				if (key && seen.has(key))
					continue;
				if (key)
					seen.add(key);
				const event = mapMessagingEvent(messaging, entry.id);
				if (!event)
					continue;
				Promise.resolve()
					.then(() => dispatch(event, messaging))
					.catch((err) => log.error("WEBHOOK", `dispatch failed for ${event.type} ${event.messageID || ""}`, err));
			}
		}
	}

	const server = http.createServer((req, res) => {
		try {
			const url = new URL(req.url, "http://localhost");
			if (req.method === "GET" && url.pathname === "/webhook") {
				const challenge = verifyChallenge(Object.fromEntries(url.searchParams), verifyToken);
				if (challenge)
					return send(res, 200, challenge);
				log.warn("WEBHOOK", "Rejected verification GET (bad mode/token)");
				return send(res, 403, "Verification token mismatch");
			}
			if (req.method === "POST" && url.pathname === "/webhook") {
				handlePost(req, res).catch((err) => {
					log.error("WEBHOOK", "POST handler error", err);
					if (!res.headersSent)
						send(res, 500, "Internal error");
				});
				return;
			}
			if (req.method === "GET" && url.pathname === "/health") {
				const status = {
					status: "ok",
					transport: "page",
					...(typeof getStatus === "function" ? getStatus() : {})
				};
				return send(res, 200, JSON.stringify(status), "application/json");
			}
			return send(res, 404, "Not found");
		} catch (err) {
			log.error("WEBHOOK", "Request handler error", err);
			if (!res.headersSent)
				send(res, 500, "Internal error");
		}
	});
	return server;
}

module.exports = { createWebhookServer, verifySignature, verifyChallenge, MAX_BODY_BYTES };
