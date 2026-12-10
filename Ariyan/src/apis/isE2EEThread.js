"use strict";

// E2EE-thread detection — see E2EE_VERDICT.md §5.
//
// Messenger E2EE threads cannot be detected from any field Facebook exposes
// to this client: the getThreadInfo GraphQL query uses a server-pinned doc_id,
// so no encryption-status field can be added client-side. This module uses a
// history probe instead:
//   - Group threads are never probed and are reported as not-E2EE. (The bot's
//     E2EE problem is the 1:1 inbox; group E2EE is out of scope.)
//   - For 1:1 threads the latest message is fetched via getThreadHistory(1):
//       * latest message has text or attachments  -> not E2EE (false)
//       * a message exists but has empty text AND no attachments/sticker
//         -> likely E2EE (true): the ciphertext is unreadable to this client
//       * no messages, a log event as the latest item, or any probe error
//         -> unknown (null)
//   - A thread whose cannot_reply_reason mentions encryption is E2EE too.
//
// Results are cached per thread in ctx.cache: 1 hour for a known answer
// (true/false), 5 minutes for unknown. This function NEVER throws — on any
// failure it returns null (unknown). A cached value can be read without any
// network call via getCachedE2EE(), and send failures can record a thread via
// markE2EE().

const CACHE_KEY_PREFIX = "e2ee_";
const TTL_KNOWN = 60 * 60 * 1000; // 1 hour
const TTL_UNKNOWN = 5 * 60 * 1000; // 5 minutes
// ctx.cache.get() returns null for a cache miss, so "unknown" needs a sentinel.
const UNKNOWN_SENTINEL = "unknown";
const E2EE_REASON_RE = /e2ee|end[- ]to[- ]end|encrypt/i;

function getCachedE2EE(ctx, threadID) {
	if (!ctx || !ctx.cache)
		return null;
	const v = ctx.cache.get(CACHE_KEY_PREFIX + String(threadID));
	if (v === true || v === false)
		return v;
	return null;
}

function markE2EE(ctx, threadID, value) {
	if (!ctx || !ctx.cache)
		return;
	if (value === true || value === false)
		ctx.cache.set(CACHE_KEY_PREFIX + String(threadID), value, TTL_KNOWN);
	else
		ctx.cache.set(CACHE_KEY_PREFIX + String(threadID), UNKNOWN_SENTINEL, TTL_UNKNOWN);
}

module.exports = function (defaultFuncs, api, ctx) {
	/**
	 * Detects whether a thread is likely end-to-end encrypted.
	 * @param {string} threadID
	 * @returns {Promise<boolean|null>} true = likely E2EE, false = not E2EE,
	 *   null = unknown (no signal or probe failed).
	 */
	return async function isE2EEThread(threadID) {
		const tid = String(threadID);
		const cached = getCachedE2EE(ctx, tid);
		if (cached !== null)
			return cached;
		// A cached "unknown" (sentinel) also short-circuits: without this,
		// threads with no signal would re-probe the GraphQL endpoint on
		// every call for the whole 5-minute window.
		if (ctx && ctx.cache && ctx.cache.get(CACHE_KEY_PREFIX + tid) === UNKNOWN_SENTINEL)
			return null;

		let info;
		try {
			info = await api.getThreadInfo(tid);
		}
		catch (_) {
			markE2EE(ctx, tid, null);
			return null;
		}
		if (!info) {
			markE2EE(ctx, tid, null);
			return null;
		}
		if (info.isGroup) {
			markE2EE(ctx, tid, false);
			return false;
		}
		if (info.canReply === false && E2EE_REASON_RE.test(String(info.cannotReplyReason || ""))) {
			markE2EE(ctx, tid, true);
			return true;
		}

		let history;
		try {
			history = await api.getThreadHistory(tid, 1);
		}
		catch (_) {
			markE2EE(ctx, tid, null);
			return null;
		}
		if (!Array.isArray(history) || history.length === 0) {
			markE2EE(ctx, tid, null);
			return null;
		}
		const latest = history[0];
		if (!latest || latest.type !== "message") {
			// Latest item is a log event (or an unknown type) — no signal.
			markE2EE(ctx, tid, null);
			return null;
		}
		const hasText = typeof latest.body === "string" && latest.body.length > 0;
		const hasAttachment = Array.isArray(latest.attachments) && latest.attachments.length > 0;
		if (hasText || hasAttachment) {
			markE2EE(ctx, tid, false);
			return false;
		}
		// A message exists but it has neither text nor attachments — the
		// ciphertext is unreadable to this client: likely E2EE.
		markE2EE(ctx, tid, true);
		return true;
	};
};

// Static helpers for other modules (sendMessage, mqttDeltaValue,
// getThreadInfo, getThreadList) — cache-only, no network.
module.exports.getCachedE2EE = getCachedE2EE;
module.exports.markE2EE = markE2EE;
