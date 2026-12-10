"use strict";
// bot/e2eeBridge/poller.js
//
// Polls the messenger-e2ee-bridge for new E2EE 1:1 messages and dispatches
// each one through the SAME handlerAction(event) the MQTT path uses, so
// commands, permissions, spam tracking and DB checks behave identically.
//
//   const poller = startPoller({ client, api, handlerAction, pollIntervalMs });
//   poller.stop(); // on re-login / shutdown — clears the timer.
//
// Design (see ~/workspace/messenger-e2ee-bridge/docs/INTEGRATION.md §2):
//   - Startup drain: the first successful poll(s) set the cursor to the last
//     message id and dispatch NOTHING — otherwise the bot re-answers old
//     messages after every restart. The drain loops while batches come back
//     full (50/page, max 20 rounds = the 1000-message store), so a backlog
//     larger than one page cannot leak into dispatch. If the drain fails,
//     the next round retries the drain (never dispatches until one drain
//     has succeeded).
//   - Dedup by message id with a capped seen-set (max 1000, oldest pruned):
//     a cursor lost across a bridge restart can re-deliver messages.
//   - Skips: the bot's own messages (else it answers itself), empty-text
//     messages (no command can hide in them), messages with no thread id.
//   - Bridge down (BRIDGE_NOT_READY / NOT_LOGGED_IN / BRIDGE_UNREACHABLE):
//     one warn line per poll round, back off to 30 s while down, never
//     crash, never tight-loop.
//   - One bad message never stalls the poller: handlerAction runs
//     fire-and-forget with a .catch log.
//   - The poll timer is unref'd so a forgotten poller can never keep the
//     process (or the test runner) alive on its own.
//
// LIMIT: the bridge watches ONE open thread at a time (single-page watcher),
// so this poller only sees the thread the bridge page currently shows.
// Multi-thread watching needs thread cycling on the bridge side.

const MAX_SEEN = 1000;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DOWN_BACKOFF_MS = 30000;
const POLL_LIMIT = 50;
const DRAIN_WINDOW_MS = 20000;
// Drain window: after a (re)start the bridge watcher re-scans the thread
// DOM and re-reports OLD messages slowly, over seconds. A one-shot drain
// on the first poll misses the ones that arrive later — they then look
// "new" and get answered (the old-reply flood), and the flood queues up
// ahead of real new messages so those look unanswered. A window absorbs
// the whole re-scan: for this long after the bridge first answers, every
// message id is recorded and NOTHING is dispatched. Only messages that
// arrive after the window are treated as new. Anchored to the first
// successful poll (not poller start) because the bridge can be down for
// a minute after a restart while it logs in.

// Error codes that mean "the bridge is down or not ready yet" — skip the
// round and back off. Any other error is also non-fatal (logged, next round
// runs on schedule), but does not trigger the backoff.
const BRIDGE_DOWN_CODES = new Set(["BRIDGE_NOT_READY", "NOT_LOGGED_IN", "BRIDGE_UNREACHABLE"]);

function getLog() {
	try {
		if (global.utils && global.utils.log)
			return global.utils.log;
	} catch (_) { /* global not ready yet — fall through to console */ }
	return {
		info: (...a) => console.log("[E2EE_BRIDGE]", ...a),
		warn: (...a) => console.warn("[E2EE_BRIDGE]", ...a),
		err: (...a) => console.error("[E2EE_BRIDGE]", ...a)
	};
}

function startPoller({ client, api, handlerAction, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS, downBackoffMs = DOWN_BACKOFF_MS, limit = POLL_LIMIT, drainWindowMs = DRAIN_WINDOW_MS } = {}) {
	const log = getLog();
	if (!client || typeof client.messages !== "function")
		throw new Error("startPoller requires a bridge client with a messages() method");
	if (typeof handlerAction !== "function")
		throw new Error("startPoller requires handlerAction");

	// The bot's own user id, for the own-message skip. getCurrentUserID is
	// defined by loginHelper.js; fall back to the global the login flow sets.
	// Resolve from EVERY source in order: a falsy getCurrentUserID() must
	// NOT block the fallback (the old ternary assigned the falsy value and
	// never tried global.GoatBot.botID, so own-message filtering silently
	// turned off and the bot answered its own messages).
	let botID = null;
	const botIdCandidates = [];
	try {
		if (api && typeof api.getCurrentUserID === "function")
			botIdCandidates.push(api.getCurrentUserID());
	} catch (_) { /* try the next source */ }
	try { botIdCandidates.push(global.GoatBot && global.GoatBot.botID); } catch (_) { /* try the next source */ }
	try { botIdCandidates.push(global.botID); } catch (_) { /* no more sources */ }
	for (const cand of botIdCandidates) {
		if (cand != null && String(cand).trim() !== "") {
			botID = String(cand);
			break;
		}
	}
	if (botID != null)
		botID = String(botID);
	if (!botID)
		log.warn("E2EE_BRIDGE", "Could not determine the bot's own user id — own-message filtering is disabled");

	// Mark a thread as E2EE in the bot's cache so replies route straight
	// through the bridge (the direct route in sendMessage.js) instead of
	// relying on the normal send failing with E2EE-flavored error text
	// first. Best-effort: the module may be unavailable in tests and
	// api.ctx may lack a cache — both no-op, never break dispatch.
	let markE2EE = null;
	try {
		markE2EE = require("../../Ariyan/src/apis/isE2EEThread").markE2EE;
	} catch (_) { /* bridge replies fall back to the send-failure retry */ }
	function markThreadE2EE(threadId) {
		try {
			if (markE2EE && api && api.ctx) markE2EE(api.ctx, String(threadId), true);
		} catch (_) { /* cache marking must never break dispatch */ }
	}

	const interval = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0
		? pollIntervalMs
		: DEFAULT_POLL_INTERVAL_MS;
	const backoff = Number.isFinite(downBackoffMs) && downBackoffMs > 0
		? downBackoffMs
		: DOWN_BACKOFF_MS;
	// Drain window (ms). 0 = one-shot drain on the first poll only
	// (the old behaviour); >0 = keep absorbing old messages for this
	// long after the bridge first answers. Tests pass 0 (or a few ms).
	const drainWindow = Number.isFinite(drainWindowMs) && drainWindowMs >= 0
		? drainWindowMs
		: DRAIN_WINDOW_MS;

	let cursor = null; // id of the last message seen (null = poll from the start)
	let drained = false;
	let drainUntil = null; // end of the drain window; set on first successful poll
	let stopped = false;
	let inFlight = false;
	let bridgeDown = false;
	let timer = null;
	const seen = new Set();
	// Second dedup layer: the watcher can re-report the SAME logical message
	// under a different DOM id (React re-render), so id-dedup alone misses
	// it and the bot answers one message many times. Remember the last
	// dispatch of each (sender|thread|text) and skip an identical one that
	// arrives within the window. Only for text messages; picture-only
	// messages rely on id-dedup. The window is 30s because the AI reply
	// itself can take 10-15s — a re-delivery that lands while the first
	// answer is still being generated must not trigger a second one. A
	// user who deliberately repeats the exact same command within 30s
	// will see only the first answer — re-send it after 30s if you really
	// mean it twice. Text is normalized (trim + collapse whitespace) so a
	// re-report with different spacing still dedupes.
	const recentDispatch = new Map();
	const RECENT_DISPATCH_WINDOW_MS = 30000;

	function remember(id) {
		seen.add(id);
		while (seen.size > MAX_SEEN) {
			// Set preserves insertion order: the first value is the oldest.
			seen.delete(seen.values().next().value);
		}
	}

	function toEvent(msg) {
		return {
			type: "message",
			messageID: msg.id,
			threadID: String(msg.threadId),
			senderID: String(msg.sender),
			body: msg.text,
			timestamp: typeof msg.timestamp === "number" ? msg.timestamp : Date.now(),
			isGroup: false,
			isE2EE: true,
			// MQTT events carry these; commands may read them.
			participantIDs: botID ? [String(msg.sender), botID] : [String(msg.sender)],
			// Attachments captured by the bridge watcher (photos the user
			// sent in the thread). Commands that read attachments (edit,
			// image tools) get them the same way as MQTT events.
			attachments: Array.isArray(msg.attachments) ? msg.attachments : []
		};
	}

	// One poll round. Returns { dispatched } on success, { ok: false } when
	// the bridge could not be polled. Never throws.
	async function pollOnce() {
		if (stopped || inFlight)
			return { ok: false, skipped: true };
		inFlight = true;
		try {
			const res = await client.messages(cursor, limit);
			bridgeDown = false;
			const messages = (res && Array.isArray(res.messages)) ? res.messages : [];

			// Drain window (see DRAIN_WINDOW_MS): while the window is open,
			// move the cursor past everything in the store and dispatch
			// nothing. The window starts on the first successful poll and
			// covers the bridge watcher's slow re-scan of old messages, so
			// no pre-restart message can ever be answered. Loops while
			// batches come back full (limit 50) so a backlog larger than
			// one page cannot leak into dispatch as "new" messages.
			// drainWindow 0 = one-shot drain on the first poll only.
			if (drainUntil === null)
				drainUntil = Date.now() + drainWindow;
			const inWindow = drainWindow > 0 ? Date.now() < drainUntil : !drained;
			if (!drained && inWindow) {
				let batch = messages;
				for (let round = 0; round < 20 && !stopped; round++) {
					for (const m of batch)
						if (m && m.id != null)
							remember(String(m.id));
					if (batch.length > 0)
						cursor = String(batch[batch.length - 1].id);
					if (batch.length < limit)
						break;
					const next = await client.messages(cursor, limit);
					batch = (next && Array.isArray(next.messages)) ? next.messages : [];
				}
				if (drainWindow === 0)
					drained = true;
				return { ok: true, dispatched: 0, drained: true };
			}
			if (!drained)
				drained = true;

			let dispatched = 0;
			for (const m of messages) {
				if (!m || m.id == null)
					continue;
				const id = String(m.id);
				const alreadySeen = seen.has(id);
				remember(id);
				cursor = id;
				if (alreadySeen)
					continue; // re-delivered after a cursor loss
				if (m.threadId == null) {
					log.warn("E2EE_BRIDGE", `skip ${id}: no thread id`);
					continue; // cannot route a message with no thread
				}
				const hasText = typeof m.text === "string" && m.text.length > 0;
				const hasAttachments = Array.isArray(m.attachments) && m.attachments.length > 0;
				if (!hasText && !hasAttachments)
					continue; // nothing captured — no command in it
				if (botID && m.sender != null && String(m.sender) === botID)
					continue; // own message — never answer ourselves
				if (m.sender == null) {
					log.warn("E2EE_BRIDGE", `skip ${id}: no sender id`);
					continue; // unknown sender — handlerCheckDB needs one
				}
				// Duplicate guard (second layer — see recentDispatch): the
				// watcher can re-report the same message under a different
				// id, so id-dedup alone lets one message through many times.
				if (hasText) {
					const normText = String(m.text).trim().replace(/\s+/g, ' ');
					const dupKey = `${m.sender}|${m.threadId}|${normText}`;
					const lastAt = recentDispatch.get(dupKey);
					const now = Date.now();
					if (lastAt != null && now - lastAt < RECENT_DISPATCH_WINDOW_MS) {
						log.warn("E2EE_BRIDGE", `skip ${id}: duplicate of a message dispatched ${now - lastAt}ms ago`);
						continue;
					}
					recentDispatch.set(dupKey, now);
					// Prune stale entries so the map stays small.
					if (recentDispatch.size > 200) {
						for (const [k, t] of recentDispatch) {
							if (now - t >= RECENT_DISPATCH_WINDOW_MS)
								recentDispatch.delete(k);
						}
					}
				}
				if (stopped)
					break;
				// This message came from the E2EE bridge, so its thread IS
				// E2EE. Mark it now so replies go straight through the
				// bridge instead of depending on the normal send failing
				// with E2EE-flavored error text first.
				markThreadE2EE(m.threadId);
				dispatched++;
				log.info("E2EE_BRIDGE", `dispatch ${id} from ${m.sender} in ${m.threadId}: ${(m.text || "").slice(0, 80)}${hasAttachments ? ` [+${m.attachments.length} attachment(s)]` : ""}`);
				// Fire-and-forget: one bad message must never stall the
				// poller. Errors are logged, not rethrown.
				Promise.resolve()
					.then(() => handlerAction(toEvent(m)))
					.catch((err) => log.warn("E2EE_BRIDGE", `handlerAction failed for bridge message ${id}`, err && err.message));
			}
			return { ok: true, dispatched };
		} catch (err) {
			// One warn line per round, no stack spam. A down bridge backs
			// off; anything else just retries next round.
			const code = err && err.code;
			if (code && BRIDGE_DOWN_CODES.has(code)) {
				bridgeDown = true;
				log.warn("E2EE_BRIDGE", `Bridge not ready (${code}) — retrying in ${Math.round(backoff / 1000)}s`);
			} else {
				log.warn("E2EE_BRIDGE", `Bridge poll failed (${code || (err && err.message) || "unknown error"}) — retrying next round`);
			}
			return { ok: false };
		} finally {
			inFlight = false;
		}
	}

	function scheduleNext(delayMs) {
		if (stopped)
			return;
		timer = setTimeout(async () => {
			timer = null;
			if (stopped)
				return;
			await pollOnce();
			scheduleNext(bridgeDown ? backoff : interval);
		}, delayMs);
		if (typeof timer.unref === "function")
			timer.unref();
	}

	function stop() {
		stopped = true;
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
	}

	// Kick off the startup drain immediately, then start the interval loop.
	// The drain promise is exposed so callers (and tests) can await it.
	const drainPromise = pollOnce()
		.then(() => { scheduleNext(interval); })
		.catch(() => { scheduleNext(interval); }); // pollOnce never throws; belt and braces.

	return {
		stop,
		pollOnce,
		drainPromise,
		getCursor: () => cursor,
		getSeenCount: () => seen.size,
		isDrained: () => drained,
		isStopped: () => stopped
	};
}

module.exports = { startPoller, MAX_SEEN, DEFAULT_POLL_INTERVAL_MS, DOWN_BACKOFF_MS };
