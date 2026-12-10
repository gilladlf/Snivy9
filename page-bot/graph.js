"use strict";
// page-bot/graph.js — minimal zero-dependency Facebook Graph API client for
// the Messenger Platform (Node 22 global fetch + FormData; no repo imports).
//
// Covers exactly what the Page transport needs: Send API (/me/messages),
// sender actions, profile lookups, reactions, and file uploads. Transient
// failures (429 / 5xx / network errors) are retried with exponential
// backoff, honoring Retry-After; API errors are rethrown as GraphApiError
// carrying Meta's error code/subcode so the caller can report them.

const { GraphApiError } = require("./errors");

const DEFAULT_API_VERSION = "v21.0";
const GRAPH_BASE = "https://graph.facebook.com";
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class GraphClient {
	constructor({
		pageAccessToken,
		fetchImpl = globalThis.fetch,
		apiVersion = DEFAULT_API_VERSION,
		timeoutMs = 15000,
		retryDelayMs = 500,
		maxRetries = 2
	} = {}) {
		if (!pageAccessToken)
			throw new Error("GraphClient: pageAccessToken is required");
		if (typeof fetchImpl !== "function")
			throw new Error("GraphClient: fetchImpl must be a function");
		this.pageAccessToken = pageAccessToken;
		this.fetch = fetchImpl;
		this.apiVersion = apiVersion;
		this.timeoutMs = timeoutMs;
		this.retryDelayMs = retryDelayMs;
		this.maxRetries = maxRetries;
	}

	_url(path, query = {}) {
		const url = new URL(`${GRAPH_BASE}/${this.apiVersion}${path}`);
		url.searchParams.set("access_token", this.pageAccessToken);
		for (const [key, value] of Object.entries(query)) {
			if (value !== undefined && value !== null)
				url.searchParams.set(key, String(value));
		}
		return url.toString();
	}

	_retryAfterMs(res) {
		const get = res.headers && typeof res.headers.get === "function"
			? res.headers.get("retry-after")
			: null;
		const seconds = Number(get);
		return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
	}

	async request(path, { method = "GET", query, json, form } = {}) {
		let lastError;
		for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
			try {
				const init = { method, signal: AbortSignal.timeout(this.timeoutMs) };
				if (json !== undefined) {
					init.headers = { "Content-Type": "application/json" };
					init.body = JSON.stringify(json);
				} else if (form !== undefined) {
					// fetch sets the multipart Content-Type + boundary itself.
					init.body = form;
				}
				const res = await this.fetch(this._url(path, query), init);
				const data = await res.json().catch(() => null);
				if (!res.ok) {
					const apiErr = data && data.error ? data.error : null;
					const error = new GraphApiError(
						apiErr
							? `Graph API error ${apiErr.code || res.status}: ${apiErr.message}`
							: `Graph API request failed with HTTP ${res.status}`,
						{ status: res.status, code: apiErr && apiErr.code, subcode: apiErr && apiErr.error_subcode }
					);
					if (TRANSIENT_STATUSES.has(res.status) && attempt < this.maxRetries) {
						lastError = error;
						await sleep(this._retryAfterMs(res) ?? this.retryDelayMs * Math.pow(2, attempt));
						continue;
					}
					throw error;
				}
				return data;
			} catch (err) {
				if (err instanceof GraphApiError)
					throw err;
				// Network / timeout errors are transient — retry, then rethrow.
				lastError = err;
				if (attempt < this.maxRetries) {
					await sleep(this.retryDelayMs * Math.pow(2, attempt));
					continue;
				}
				throw err;
			}
		}
		throw lastError;
	}

	// Page identity (used at boot to learn the Page ID + name).
	getPageInfo() {
		return this.request("/me", { query: { fields: "id,name" } });
	}

	// Profile of a person by Page-scoped ID. Meta only exposes name /
	// first_name / last_name / profile_pic for PSIDs — no gender or vanity.
	getProfile(psid) {
		return this.request(`/${encodeURIComponent(String(psid))}`, {
			query: { fields: "name,first_name,last_name,profile_pic" }
		});
	}

	// Send API: text, attachment URLs, templates, sender actions.
	sendMessage(payload) {
		return this.request("/me/messages", { method: "POST", json: payload });
	}

	senderAction(recipientId, action) {
		return this.request("/me/messages", {
			method: "POST",
			json: { recipient: { id: String(recipientId) }, sender_action: action }
		});
	}

	// React to a message. `reaction` is a name: like | love | haha | wow |
	// sad | angry. Implemented per Meta's documented reactions edge — NOT
	// live-tested yet; verify with a single reaction first (see README).
	react(messageId, reaction) {
		return this.request(`/${encodeURIComponent(String(messageId))}/reactions`, {
			method: "POST",
			json: { reaction }
		});
	}

	unreact(messageId) {
		return this.request(`/${encodeURIComponent(String(messageId))}/reactions`, {
			method: "DELETE"
		});
	}

	// Send API file upload (multipart): recipient + message as JSON strings,
	// file bytes as `filedata`. Used for stream/Buffer attachments.
	sendMessageWithFile({ recipientId, message, fileBuffer, filename, mimeType }) {
		const form = new FormData();
		form.append("recipient", JSON.stringify({ id: String(recipientId) }));
		form.append("message", JSON.stringify(message));
		form.append(
			"filedata",
			new Blob([fileBuffer], { type: mimeType || "application/octet-stream" }),
			filename || "attachment.bin"
		);
		return this.request("/me/messages", { method: "POST", form });
	}
}

module.exports = { GraphClient, DEFAULT_API_VERSION, GRAPH_BASE };
