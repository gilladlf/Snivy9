"use strict";
// page-bot/mapper.js — Messenger webhook event -> Goat event shape.
//
// The command engine (bot/handler/handlerEvents.js) expects fca-style
// events: type / senderID / userID / author / threadID / messageID / body /
// attachments / isGroup / messageReply / reaction. Page conversations are
// always 1:1, so threadID == sender PSID and isGroup is always false.
//
// Ignored (returns null): echo messages (our own outbound traffic),
// delivery/read receipts, optins, referrals, account linking, and anything
// else the engine has no handler for.

// Webhook attachment type -> fca-style attachment type. Commands that look
// at attachments expect fca's vocabulary ("photo" for images).
const ATTACHMENT_TYPE_MAP = {
	image: "photo",
	video: "video",
	audio: "audio",
	file: "file",
	location: "location",
	fallback: "share",
	template: "share"
};

function mapAttachment(att) {
	const payload = (att && att.payload) || {};
	const mapped = {
		type: ATTACHMENT_TYPE_MAP[att.type] || att.type || "file",
		rawType: att.type || null,
		url: payload.url || null,
		ID: null,
		filename: payload.file_name || payload.name || null,
		payload
	};
	if (payload.coordinates)
		mapped.coordinates = payload.coordinates;
	if (payload.sticker_id)
		mapped.stickerID = payload.sticker_id;
	return mapped;
}

// Stable dedupe key for one messaging object. Meta retries send the exact
// same payload, so the key must come only from fields that are identical
// across retries (mid / payload / timestamp — never a generated value).
function dedupeKey(messaging) {
	if (!messaging || typeof messaging !== "object")
		return null;
	if (messaging.message)
		return `msg:${messaging.message.mid || ""}`;
	if (messaging.postback)
		return `pb:${messaging.postback.mid || messaging.postback.payload || ""}:${messaging.timestamp || ""}`;
	if (messaging.reaction)
		return `react:${messaging.reaction.mid || ""}:${messaging.reaction.action || ""}:${messaging.reaction.reaction || ""}:${messaging.timestamp || ""}`;
	return null;
}

function baseEvent(messaging, pageId) {
	const senderId = String(messaging.sender.id);
	return {
		senderID: senderId,
		userID: senderId,
		author: senderId,
		threadID: senderId,
		isGroup: false,
		timestamp: messaging.timestamp || Date.now(),
		pageID: pageId ? String(pageId) : null
	};
}

function mapMessagingEvent(messaging, pageId) {
	if (!messaging || typeof messaging !== "object")
		return null;
	if (!messaging.sender || !messaging.sender.id)
		return null;

	if (messaging.message) {
		const m = messaging.message;
		// Echo of our own outbound message — never feed it back to the engine.
		if (m.is_echo)
			return null;
		const isReply = Boolean(m.reply_to && m.reply_to.mid);
		const text = typeof m.text === "string"
			? m.text
			: (m.quick_reply && typeof m.quick_reply.payload === "string" ? m.quick_reply.payload : "");
		const event = {
			...baseEvent(messaging, pageId),
			type: isReply ? "message_reply" : "message",
			messageID: m.mid,
			body: text,
			attachments: Array.isArray(m.attachments) ? m.attachments.map(mapAttachment) : []
		};
		if (isReply)
			event.messageReply = { messageID: m.reply_to.mid };
		if (m.quick_reply)
			event.quickReply = m.quick_reply;
		return event;
	}

	if (messaging.postback) {
		const p = messaging.postback;
		return {
			...baseEvent(messaging, pageId),
			type: "message",
			messageID: p.mid || `pb_${messaging.timestamp || Date.now()}`,
			body: typeof p.payload === "string" ? p.payload : "",
			attachments: [],
			postback: p
		};
	}

	if (messaging.reaction) {
		const r = messaging.reaction;
		return {
			...baseEvent(messaging, pageId),
			type: "message_reaction",
			messageID: r.mid,
			reaction: r.emoji || r.reaction || "",
			reactionAction: r.action || "react",
			body: "",
			attachments: []
		};
	}

	// delivery, read, optin, referral, account_linking, checkout_update,
	// payment, etc. — the engine has no use for these.
	return null;
}

module.exports = { mapMessagingEvent, mapAttachment, dedupeKey, ATTACHMENT_TYPE_MAP };
