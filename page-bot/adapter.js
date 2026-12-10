"use strict";
// page-bot/adapter.js — fca-compatible `api` surface backed by the Messenger
// Platform (Send + Graph) APIs.
//
// Commands call the same api.* methods as on the personal-account transport:
// sendMessage, getUserInfo, getThreadInfo, getCurrentUserID,
// setMessageReaction, markAsRead, sendTypingIndicator, ... Methods the Page
// API cannot do (unsend, group admin, nicknames, thread color/title/emoji,
// thread list, friends, edit) fail with a clear PageTransportError instead
// of crashing — every call site already handles rejected promises.
//
// Differences from fca that commands should know about (also in README):
//   - No mentions and no message effects: they are stripped on send.
//   - No reply-to: message.reply() sends a normal message to the thread.
//   - Text is chunked at the Send API's 2000-char limit.
//   - One attachment per message: multi-attachment sends become several
//     messages (text first, then attachments, in order).
//   - getUserInfo has no gender/vanity (Meta does not expose them for PSIDs).
//   - getThreadInfo synthesizes a 1:1 thread (user + Page, no admins).
//   - markAsReadAll is a no-op: a Page has no "all threads" seen state.

const { PageTransportError } = require("./errors");

const TEXT_LIMIT = 2000;
const PROFILE_CACHE_TTL_MS = 60 * 60 * 1000;
const THREAD_INFO_CACHE_TTL_MS = 5 * 60 * 1000;

const REACTION_BY_EMOJI = {
	"👍": "like",
	"❤️": "love",
	"😆": "haha",
	"😂": "haha",
	"😮": "wow",
	"😲": "wow",
	"😢": "sad",
	"😭": "sad",
	"😡": "angry",
	"😠": "angry"
};
const REACTION_NAMES = new Set(["like", "love", "haha", "wow", "sad", "angry"]);

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "avi", "mkv", "webm", "3gp"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac"]);
const MIME_BY_EXT = {
	jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
	webp: "image/webp", bmp: "image/bmp", mp4: "video/mp4", mov: "video/quicktime",
	webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
	m4a: "audio/mp4", aac: "audio/aac", pdf: "application/pdf"
};

// Methods the Messenger Platform API does not offer for Pages, with the
// reason each one fails. Anything NOT listed here and NOT implemented is
// caught by the Proxy below with a generic message.
const UNSUPPORTED_METHODS = {
	unsendMessage: "Pages cannot unsend messages",
	removeUserFromGroup: "Page conversations are 1:1 — there is no group to remove from",
	addUserToGroup: "Page conversations are 1:1 — nobody can be added",
	changeNickname: "nicknames do not exist in Page conversations",
	changeThreadColor: "thread color cannot be changed from a Page",
	setTitle: "thread titles cannot be changed from a Page",
	changeThreadEmoji: "thread emoji cannot be changed from a Page",
	changeGroupImage: "Page conversations have no group image",
	getThreadList: "the Page transport has no thread list",
	getFriendsList: "Pages have no friends list",
	getThreadHistory: "message history is not available through the Page transport",
	editMessage: "sent messages cannot be edited through the Send API",
	changeAvatar: "the Page avatar cannot be changed from here",
	getUID: "profile URLs cannot be resolved to IDs through the Page transport"
};

function extensionOf(name) {
	if (!name || typeof name !== "string")
		return "";
	const match = name.split("?")[0].split("#")[0].match(/\.([A-Za-z0-9]+)$/);
	return match ? match[1].toLowerCase() : "";
}

function detectAttachmentType(name) {
	const ext = extensionOf(name);
	if (IMAGE_EXTS.has(ext))
		return "image";
	if (VIDEO_EXTS.has(ext))
		return "video";
	if (AUDIO_EXTS.has(ext))
		return "audio";
	return "file";
}

function mimeFor(name) {
	return MIME_BY_EXT[extensionOf(name)] || "application/octet-stream";
}

// Magic-byte sniffing for streams that carry no filename (e.g. axios
// response streams): images render inline only when sent as type "image".
function sniffAttachmentType(buffer, fallback = "file") {
	if (!Buffer.isBuffer(buffer) || buffer.length < 4)
		return fallback;
	if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF)
		return "image"; // JPEG
	if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47)
		return "image"; // PNG
	if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38)
		return "image"; // GIF
	if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
		&& buffer.length >= 12 && buffer.toString("ascii", 8, 12) === "WEBP")
		return "image"; // WebP
	if (buffer.length >= 8 && buffer.toString("ascii", 4, 8) === "ftyp")
		return "video"; // MP4/MOV
	if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33)
		return "audio"; // MP3 with ID3
	return fallback;
}

function emojiToReaction(emoji) {
	if (typeof emoji === "string" && REACTION_NAMES.has(emoji))
		return emoji;
	if (typeof emoji === "string" && REACTION_BY_EMOJI[emoji])
		return REACTION_BY_EMOJI[emoji];
	return "like";
}

// Split long text at the Send API's 2000-char limit, preferring a break at
// a newline (then a space) inside the last 200 chars of the window so words
// are not cut mid-way unless a single word exceeds the limit.
function splitText(text, limit = TEXT_LIMIT) {
	if (!text)
		return [];
	if (text.length <= limit)
		return [text];
	const chunks = [];
	let rest = text;
	while (rest.length > limit) {
		let cut = limit;
		const windowStart = Math.max(0, limit - 200);
		const nl = rest.lastIndexOf("\n", limit);
		const sp = rest.lastIndexOf(" ", limit);
		if (nl >= windowStart)
			cut = nl + 1;
		else if (sp >= windowStart)
			cut = sp + 1;
		chunks.push(rest.slice(0, cut).trimEnd());
		rest = rest.slice(cut).trimStart();
	}
	if (rest)
		chunks.push(rest);
	return chunks;
}

function isStream(value) {
	return value !== null && typeof value === "object"
		&& (typeof value.pipe === "function" || typeof value[Symbol.asyncIterator] === "function");
}

async function streamToBuffer(stream) {
	const chunks = [];
	for await (const chunk of stream)
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return Buffer.concat(chunks);
}

function streamName(stream, fallback) {
	if (stream && typeof stream.path === "string" && stream.path)
		return stream.path.split(/[\\/]/).pop();
	return fallback;
}

// Normalize fca's attachment shapes to one list:
//   { kind: "url", url, type } | { kind: "stream", stream, name, type } |
//   { kind: "buffer", buffer, name, type }
function normalizeAttachments(attachment) {
	if (attachment === undefined || attachment === null)
		return [];
	const list = Array.isArray(attachment) ? attachment : [attachment];
	const out = [];
	for (const item of list) {
		if (typeof item === "string") {
			if (/^https?:\/\//i.test(item)) {
				out.push({ kind: "url", url: item, type: detectAttachmentType(item) });
			} else {
				throw new PageTransportError(
					`sendMessage: attachment "${item}" is a local file path — the Page transport needs a readable stream or an http(s) URL`
				);
			}
		} else if (Buffer.isBuffer(item)) {
			out.push({ kind: "buffer", buffer: item, name: "attachment.bin", type: "file" });
		} else if (isStream(item)) {
			const name = streamName(item, "attachment.bin");
			out.push({ kind: "stream", stream: item, name, type: detectAttachmentType(name) });
		} else if (item && typeof item === "object") {
			// fca map form { localPath: remoteUrl } — send the URL values.
			const urls = Object.values(item).filter((v) => typeof v === "string" && /^https?:\/\//i.test(v));
			if (urls.length === 0)
				throw new PageTransportError("sendMessage: unsupported attachment object (expected a stream, Buffer, URL string, or {localPath: url} map)");
			for (const url of urls)
				out.push({ kind: "url", url, type: detectAttachmentType(url) });
		} else {
			throw new PageTransportError(`sendMessage: unsupported attachment of type ${typeof item}`);
		}
	}
	return out;
}

// Normalize fca's message shapes. Mentions and message effects are dropped:
// the Send API has neither, and sending them would fail the whole request.
function normalizeMessage(message) {
	if (typeof message === "string")
		return { text: message, attachments: [] };
	if (message && typeof message === "object") {
		return {
			text: typeof message.body === "string" ? message.body : "",
			attachments: normalizeAttachments(message.attachment)
		};
	}
	throw new PageTransportError("sendMessage: message must be a string or an object with a body");
}

function createPageApi({ graph, pageId = null, pageName = "Page" } = {}) {
	if (!graph)
		throw new Error("createPageApi: graph client is required");
	const state = { pageId: pageId ? String(pageId) : null, pageName };
	const profileCache = new Map(); // psid -> { profile, expiresAt }
	const threadInfoCache = new Map(); // psid -> { info, expiresAt }

	function unsupported(method, detail) {
		return new PageTransportError(
			`api.${method} is not supported on the Facebook Page transport` +
			(detail ? ` — ${detail}` : "") +
			`. The Messenger Platform API does not offer this for Pages.`
		);
	}

	// fca calls the callback AND returns a promise; mirror that.
	function withCallback(promise, callback) {
		if (typeof callback === "function")
			promise.then((info) => callback(null, info)).catch((err) => callback(err));
		return promise;
	}

	function toMessageInfo(res, threadID) {
		return {
			messageID: res && res.message_id ? String(res.message_id) : null,
			threadID: String(threadID),
			timestamp: Date.now()
		};
	}

	async function sendMessage(message, threadID, callback, replyToMessageID) {
		const cb = typeof callback === "function" ? callback : null;
		// replyToMessageID is accepted and ignored: the Send API has no
		// reply-to, so message.reply() is a normal message to the thread.
		void replyToMessageID;
		const promise = (async () => {
			if (threadID === undefined || threadID === null || threadID === "")
				throw new PageTransportError("sendMessage: threadID (recipient PSID) is required");
			const recipientId = String(threadID);
			const { text, attachments } = normalizeMessage(message);
			if (!text && attachments.length === 0)
				throw new PageTransportError("sendMessage: nothing to send (empty body and no attachment)");

			let lastInfo = null;
			for (const chunk of splitText(text)) {
				const res = await graph.sendMessage({
					recipient: { id: recipientId },
					messaging_type: "RESPONSE",
					message: { text: chunk }
				});
				lastInfo = toMessageInfo(res, recipientId);
			}
			for (const att of attachments) {
				if (att.kind === "url") {
					const res = await graph.sendMessage({
						recipient: { id: recipientId },
						messaging_type: "RESPONSE",
						message: { attachment: { type: att.type, payload: { url: att.url, is_reusable: true } } }
					});
					lastInfo = toMessageInfo(res, recipientId);
				} else {
					const buffer = att.kind === "buffer" ? att.buffer : await streamToBuffer(att.stream);
					const type = att.type === "file" ? sniffAttachmentType(buffer, "file") : att.type;
					const res = await graph.sendMessageWithFile({
						recipientId,
						message: { attachment: { type, payload: {} } },
						fileBuffer: buffer,
						filename: att.name,
						mimeType: mimeFor(att.name)
					});
					lastInfo = toMessageInfo(res, recipientId);
				}
			}
			return lastInfo;
		})();
		return withCallback(promise, cb);
	}

	async function fetchProfile(psid) {
		const cached = profileCache.get(psid);
		if (cached && cached.expiresAt > Date.now())
			return cached.profile;
		const raw = await graph.getProfile(psid);
		const name = raw.name
			|| [raw.first_name, raw.last_name].filter(Boolean).join(" ")
			|| `User ${psid}`;
		const profile = {
			name,
			firstName: raw.first_name || "",
			lastName: raw.last_name || "",
			vanity: null,
			thumbSrc: raw.profile_pic || null,
			profileUrl: null,
			gender: null,
			type: "user",
			isFriend: false,
			isBirthday: false
		};
		profileCache.set(psid, { profile, expiresAt: Date.now() + PROFILE_CACHE_TTL_MS });
		return profile;
	}

	function getUserInfo(id, callback) {
		const cb = typeof callback === "function" ? callback : null;
		const promise = (async () => {
			const ids = (Array.isArray(id) ? id : [id]).map(String);
			const out = {};
			for (const psid of ids)
				out[psid] = await fetchProfile(psid);
			return out;
		})();
		return withCallback(promise, cb);
	}

	function getThreadInfo(threadID, callback) {
		const cb = typeof callback === "function" ? callback : null;
		const promise = (async () => {
			const psid = String(threadID);
			const cached = threadInfoCache.get(psid);
			if (cached && cached.expiresAt > Date.now())
				return cached.info;
			const profile = await fetchProfile(psid);
			// Shape threadsData.create/refreshInfo expects (see
			// database/controller/threadsData.js): threadName, userInfo[],
			// adminIDs[], nicknames{}, threadType (1 = 1:1, 2 = group).
			const info = {
				threadID: psid,
				threadName: profile.name,
				threadType: 1,
				userInfo: [
					{ id: psid, name: profile.name, gender: null },
					{ id: state.pageId || "", name: state.pageName, gender: null }
				],
				adminIDs: [],
				nicknames: {},
				emoji: null,
				imageSrc: profile.thumbSrc,
				approvalMode: false,
				threadTheme: null
			};
			threadInfoCache.set(psid, { info, expiresAt: Date.now() + THREAD_INFO_CACHE_TTL_MS });
			return info;
		})();
		return withCallback(promise, cb);
	}

	function getCurrentUserID() {
		return state.pageId || "";
	}

	function setPageId(id) {
		if (id)
			state.pageId = String(id);
	}

	function setPageName(name) {
		if (name)
			state.pageName = name;
	}

	function setMessageReaction(emoji, messageID, callback) {
		const cb = typeof callback === "function" ? callback : null;
		const promise = (async () => {
			if (!messageID)
				throw new PageTransportError("setMessageReaction: messageID is required");
			if (!emoji)
				await graph.unreact(messageID);
			else
				await graph.react(messageID, emojiToReaction(emoji));
			return { messageID: String(messageID) };
		})();
		return withCallback(promise, cb);
	}

	function markAsRead(threadID, callback) {
		const cb = typeof callback === "function" ? callback : null;
		const promise = graph.senderAction(String(threadID), "mark_seen").then(() => true);
		return withCallback(promise, cb);
	}

	// No-op by design: a Page has no "all threads" seen state. autoseen.js
	// calls this on every message; throwing would spam the logs.
	async function markAsReadAll() {
		return true;
	}

	function sendTypingIndicator(typing, threadID, callback) {
		const cb = typeof callback === "function" ? callback : null;
		const promise = graph.senderAction(String(threadID), typing ? "typing_on" : "typing_off").then(() => true);
		return withCallback(promise, cb);
	}

	// fca's setOptions (log level etc.) has no Page equivalent; accept and
	// ignore so loadData's auto-sync path (if ever enabled) does not crash.
	function setOptions() {
		return undefined;
	}

	const api = {
		sendMessage,
		getUserInfo,
		getThreadInfo,
		getCurrentUserID,
		setMessageReaction,
		markAsRead,
		markAsReadAll,
		sendTypingIndicator,
		setOptions,
		setPageId,
		setPageName
	};
	for (const [method, detail] of Object.entries(UNSUPPORTED_METHODS))
		api[method] = () => Promise.reject(unsupported(method, detail));

	// Any other api.* a command reaches for fails with a clear message
	// instead of "api.X is not a function". Rejected promises (never sync
	// throws) so fire-and-forget callers surface as logged rejections,
	// never as uncaught exceptions.
	return new Proxy(api, {
		get(target, prop) {
			if (prop in target)
				return target[prop];
			if (typeof prop === "symbol")
				return undefined;
			if (prop === "then" || prop === "inspect" || prop === "toJSON")
				return undefined;
			return () => Promise.reject(unsupported(String(prop)));
		}
	});
}

module.exports = {
	createPageApi,
	splitText,
	detectAttachmentType,
	sniffAttachmentType,
	emojiToReaction,
	normalizeMessage,
	normalizeAttachments,
	mimeFor,
	TEXT_LIMIT,
	UNSUPPORTED_METHODS
};
