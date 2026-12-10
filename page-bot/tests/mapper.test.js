"use strict";
// page-bot/tests/mapper.test.js — webhook event -> Goat event mapping.
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mapMessagingEvent, mapAttachment, dedupeKey } = require("../mapper.js");

const PAGE_ID = "111222333";

function messageEvent(overrides = {}) {
	return {
		sender: { id: "444555666" },
		recipient: { id: PAGE_ID },
		timestamp: 1700000000000,
		message: {
			mid: "m_1",
			text: "-ping",
			...overrides
		}
	};
}

test("plain message maps to a Goat message event", () => {
	const event = mapMessagingEvent(messageEvent(), PAGE_ID);
	assert.equal(event.type, "message");
	assert.equal(event.senderID, "444555666");
	assert.equal(event.userID, "444555666");
	assert.equal(event.author, "444555666");
	assert.equal(event.threadID, "444555666");
	assert.equal(event.messageID, "m_1");
	assert.equal(event.body, "-ping");
	assert.equal(event.isGroup, false);
	assert.equal(event.pageID, PAGE_ID);
	assert.deepEqual(event.attachments, []);
	assert.equal(event.timestamp, 1700000000000);
});

test("message with reply_to maps to message_reply with messageReply", () => {
	const event = mapMessagingEvent(messageEvent({ reply_to: { mid: "m_0" } }), PAGE_ID);
	assert.equal(event.type, "message_reply");
	assert.deepEqual(event.messageReply, { messageID: "m_0" });
});

test("attachment-only message keeps fca-style attachments and empty body", () => {
	const event = mapMessagingEvent(messageEvent({
		text: undefined,
		attachments: [
			{ type: "image", payload: { url: "https://example.com/a.jpg" } },
			{ type: "file", payload: { url: "https://example.com/b.pdf", file_name: "b.pdf" } }
		]
	}), PAGE_ID);
	assert.equal(event.body, "");
	assert.equal(event.attachments.length, 2);
	assert.equal(event.attachments[0].type, "photo"); // fca vocabulary
	assert.equal(event.attachments[0].rawType, "image");
	assert.equal(event.attachments[0].url, "https://example.com/a.jpg");
	assert.equal(event.attachments[1].type, "file");
	assert.equal(event.attachments[1].filename, "b.pdf");
});

test("quick_reply payload becomes the body", () => {
	const event = mapMessagingEvent(messageEvent({
		text: "Yes",
		quick_reply: { payload: "CONFIRM_YES" }
	}), PAGE_ID);
	assert.equal(event.body, "Yes");
	assert.deepEqual(event.quickReply, { payload: "CONFIRM_YES" });
});

test("quick_reply without text uses the payload as the body", () => {
	const event = mapMessagingEvent(messageEvent({
		text: undefined,
		quick_reply: { payload: "CONFIRM_YES" }
	}), PAGE_ID);
	assert.equal(event.body, "CONFIRM_YES");
});

test("echo messages are ignored", () => {
	assert.equal(mapMessagingEvent(messageEvent({ is_echo: true }), PAGE_ID), null);
});

test("postback maps to a message event with the payload as body", () => {
	const event = mapMessagingEvent({
		sender: { id: "444555666" },
		recipient: { id: PAGE_ID },
		timestamp: 1700000000000,
		postback: { mid: "m_pb", payload: "MENU_HELP", title: "Help" }
	}, PAGE_ID);
	assert.equal(event.type, "message");
	assert.equal(event.body, "MENU_HELP");
	assert.equal(event.messageID, "m_pb");
	assert.equal(event.threadID, "444555666");
});

test("reaction maps to message_reaction with the emoji", () => {
	const event = mapMessagingEvent({
		sender: { id: "444555666" },
		recipient: { id: PAGE_ID },
		timestamp: 1700000000000,
		reaction: { mid: "m_7", action: "react", reaction: "love", emoji: "❤️" }
	}, PAGE_ID);
	assert.equal(event.type, "message_reaction");
	assert.equal(event.messageID, "m_7");
	assert.equal(event.reaction, "❤️");
	assert.equal(event.reactionAction, "react");
	assert.equal(event.threadID, "444555666");
});

test("delivery / read / optin events are ignored", () => {
	const base = { sender: { id: "444555666" }, recipient: { id: PAGE_ID }, timestamp: 1 };
	assert.equal(mapMessagingEvent({ ...base, delivery: { mids: ["m_1"] } }, PAGE_ID), null);
	assert.equal(mapMessagingEvent({ ...base, read: { watermark: 1 } }, PAGE_ID), null);
	assert.equal(mapMessagingEvent({ ...base, optin: { ref: "x" } }, PAGE_ID), null);
	assert.equal(mapMessagingEvent({ ...base }, PAGE_ID), null);
	assert.equal(mapMessagingEvent(null, PAGE_ID), null);
	assert.equal(mapMessagingEvent({ sender: {}, message: { mid: "m_1", text: "x" } }, PAGE_ID), null);
});

test("mapAttachment keeps coordinates and sticker ids", () => {
	const loc = mapAttachment({ type: "location", payload: { coordinates: { lat: 23.8, long: 90.4 } } });
	assert.equal(loc.type, "location");
	assert.deepEqual(loc.coordinates, { lat: 23.8, long: 90.4 });
	const sticker = mapAttachment({ type: "image", payload: { url: "https://x/s.png", sticker_id: "123" } });
	assert.equal(sticker.stickerID, "123");
});

test("dedupeKey is stable per event kind", () => {
	assert.equal(dedupeKey(messageEvent()), "msg:m_1");
	assert.equal(dedupeKey({
		sender: { id: "1" }, timestamp: 5,
		postback: { payload: "P" }
	}), "pb:P:5");
	assert.equal(dedupeKey({
		sender: { id: "1" }, timestamp: 9,
		reaction: { mid: "m_2", action: "react", reaction: "like" }
	}), "react:m_2:react:like:9");
	assert.equal(dedupeKey({ sender: { id: "1" }, delivery: {} }), null);
	assert.equal(dedupeKey(null), null);
});
