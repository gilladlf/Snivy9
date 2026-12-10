"use strict";
// page-bot/dedupe.js — small TTL seen-set for webhook dedup.
//
// Meta delivers webhooks at-least-once: a retried delivery carries the same
// event, and re-running a command on it would double-reply. The webhook
// server records each processed event's dedupe key here and skips repeats.
// Lazy expiry only (no timers, so it never keeps the process alive).

class SeenCache {
	constructor({ ttlMs = 10 * 60 * 1000, maxSize = 2000 } = {}) {
		this.ttlMs = ttlMs;
		this.maxSize = maxSize;
		this.entries = new Map(); // key -> timestamp (insertion ordered)
	}

	has(key) {
		const ts = this.entries.get(key);
		if (ts === undefined)
			return false;
		if (Date.now() - ts > this.ttlMs) {
			this.entries.delete(key);
			return false;
		}
		return true;
	}

	add(key) {
		// Re-adding refreshes position so eviction drops the true oldest.
		if (this.entries.has(key))
			this.entries.delete(key);
		this.entries.set(key, Date.now());
		while (this.entries.size > this.maxSize) {
			const oldest = this.entries.keys().next().value;
			this.entries.delete(oldest);
		}
		return true;
	}

	get size() {
		return this.entries.size;
	}
}

module.exports = { SeenCache };
