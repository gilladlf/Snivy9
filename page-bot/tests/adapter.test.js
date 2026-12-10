"use strict";
// page-bot/tests/adapter.test.js — fca-compatible api surface over a stubbed
// Graph client: send payloads, chunking, attachments, profile/thread
// shapes, reactions, and clear failures for unsupported methods.
// Run: node --test page-bot/tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const {
	createPageApi,
	splitText,
	detectAttachmentType,
	sniffAttachmentType,
	emojiToReaction,
	TEXT_LIMIT
} = require("../adapter.js");
const { PageTransportError } = require("../errors.js");

function stubGraph() {
	const calls = {
		sendMessage: [],
		sendMessageWithFile: [],
		senderAction: [],
		getProfile: [],
		react: [],
		unreact: []
	};
	let midCounter = 0;
	return {
		calls,
		async sendMessage(payload) {
			calls.sendMessage.push(payload);
			return { recipient_id: payload.recipient.id, message_id: `m_${++midCounter}` };
		},
		async sendMessageWithFile(args) {
			calls.sendMessageWithFile.push(args);
			return { recipient_id: args.recipientId, message_id: `m_${++midCounter}` };
		},
		async senderAction(id, action) {
			calls.senderAction.push({ id, action });
			return {};
		},
		async getProfile(psid) {
			calls.getProfile.push(psid);
			return {
				name: "Test User",
				first_name: "Test",
				last_name: "User",
				profile_pic: "https://example.com/pic.jpg"
			};
		},
		async react(id, reaction) {
			calls.react.push({ id, reaction });
			return {};
		},
		async unreact(id) {
			calls.unreact.push(id);
			return {};
		}
	};
}

function apiWith(graph = stubGraph(), opts = {}) {
	return {
		graph,
		api: createPageApi({ graph, pageId: "111222333", pageName: "Test Page", ...opts })
	};
}

test("sendMessage sends a RESPONSE text message and returns its messageID", async () => {
	const { graph, api } = apiWith();
	const info = await api.sendMessage("hello", "444555666");
	assert.equal(graph.calls.sendMessage.length, 1);
	assert.deepEqual(graph.calls.sendMessage[0], {
		recipient: { id: "444555666" },
		messaging_type: "RESPONSE",
		message: { text: "hello" }
	});
	assert.equal(info.messageID, "m_1");
	assert.equal(info.threadID, "444555666");
});

test("sendMessage chunks long text at the 2000-char limit", async () => {
	const { graph, api } = apiWith();
	const info = await api.sendMessage("a".repeat(4500), "1");
	assert.equal(graph.calls.sendMessage.length, 3);
	assert.deepEqual(
		graph.calls.sendMessage.map((c) => c.message.text.length),
		[2000, 2000, 500]
	);
	assert.equal(info.messageID, "m_3"); // last chunk's id
});

test("sendMessage splits at a newline when one is near the limit", async () => {
	const text = "x".repeat(1900) + "\n" + "y".repeat(500);
	const chunks = splitText(text);
	assert.equal(chunks.length, 2);
	assert.equal(chunks[0], "x".repeat(1900));
	assert.equal(chunks[1], "y".repeat(500));
});

test("splitText handles short, exact-limit, and empty input", () => {
	assert.deepEqual(splitText(""), []);
	assert.deepEqual(splitText("abc"), ["abc"]);
	assert.deepEqual(splitText("a".repeat(TEXT_LIMIT)), ["a".repeat(TEXT_LIMIT)]);
	assert.deepEqual(splitText("a".repeat(TEXT_LIMIT + 1)).map((c) => c.length), [TEXT_LIMIT, 1]);
});

test("sendMessage sends a URL attachment with its detected type", async () => {
	const { graph, api } = apiWith();
	await api.sendMessage(
		{ body: "look", attachment: "https://example.com/cat.jpg" },
		"1"
	);
	assert.equal(graph.calls.sendMessage.length, 2);
	assert.equal(graph.calls.sendMessage[0].message.text, "look");
	assert.deepEqual(graph.calls.sendMessage[1].message, {
		attachment: {
			type: "image",
			payload: { url: "https://example.com/cat.jpg", is_reusable: true }
		}
	});
});

test("sendMessage strips mentions and effects", async () => {
	const { graph, api } = apiWith();
	await api.sendMessage(
		{ body: "hi @Test", mentions: [{ tag: "Test", id: "1" }], effect: "fire" },
		"1"
	);
	assert.equal(graph.calls.sendMessage.length, 1);
	assert.deepEqual(graph.calls.sendMessage[0].message, { text: "hi @Test" });
});

test("sendMessage supports the fca callback style", async () => {
	const { api } = apiWith();
	const seen = await new Promise((resolve, reject) => {
		api.sendMessage("hi", "1", (err, info) => (err ? reject(err) : resolve(info)));
	});
	assert.equal(seen.messageID, "m_1");
});

test("sendMessage ignores a string third argument (reply-to messageID)", async () => {
	const { graph, api } = apiWith();
	// message.reply passes (form, threadID, callback, messageID); some
	// commands pass a messageID string as the 3rd argument instead.
	const info = await api.sendMessage("hi", "1", "m_original");
	assert.equal(info.messageID, "m_1");
	assert.equal(graph.calls.sendMessage.length, 1);
});

test("sendMessage uploads a stream attachment with its filename and type", async () => {
	const { graph, api } = apiWith();
	const stream = Readable.from([Buffer.from("fake-png-bytes")]);
	stream.path = "/tmp/cache/photo.png";
	await api.sendMessage({ body: "", attachment: stream }, "1");
	assert.equal(graph.calls.sendMessageWithFile.length, 1);
	const upload = graph.calls.sendMessageWithFile[0];
	assert.equal(upload.recipientId, "1");
	assert.equal(upload.filename, "photo.png");
	assert.equal(upload.mimeType, "image/png");
	assert.equal(upload.message.attachment.type, "image");
	assert.equal(upload.fileBuffer.toString(), "fake-png-bytes");
});

test("sendMessage sniffs the type of an unnamed stream from magic bytes", async () => {
	const { graph, api } = apiWith();
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from("rest")]);
	await api.sendMessage({ attachment: png }, "1");
	assert.equal(graph.calls.sendMessageWithFile[0].message.attachment.type, "image");
});

test("sendMessage sends each attachment as its own message, in order", async () => {
	const { graph, api } = apiWith();
	await api.sendMessage(
		{ body: "two", attachment: ["https://example.com/a.jpg", "https://example.com/b.mp4"] },
		"1"
	);
	assert.equal(graph.calls.sendMessage.length, 3);
	assert.equal(graph.calls.sendMessage[1].message.attachment.type, "image");
	assert.equal(graph.calls.sendMessage[2].message.attachment.type, "video");
});

test("sendMessage accepts the fca {localPath: url} attachment map", async () => {
	const { graph, api } = apiWith();
	await api.sendMessage(
		{ body: "guide", attachment: { "/local/guide.png": "https://i.ibb.co/x/guide.png" } },
		"1"
	);
	assert.equal(graph.calls.sendMessage.length, 2);
	assert.equal(graph.calls.sendMessage[1].message.attachment.payload.url, "https://i.ibb.co/x/guide.png");
});

test("sendMessage rejects empty sends and local-path attachments clearly", async () => {
	const { api } = apiWith();
	await assert.rejects(
		() => api.sendMessage("", "1"),
		(err) => err instanceof PageTransportError && /nothing to send/.test(err.message)
	);
	await assert.rejects(
		() => api.sendMessage({ attachment: "/tmp/local.png" }, "1"),
		(err) => err instanceof PageTransportError && /local file path/.test(err.message)
	);
	await assert.rejects(
		() => api.sendMessage(null, "1"),
		(err) => err instanceof PageTransportError && /must be a string/.test(err.message)
	);
});

test("getUserInfo returns the fca map shape and caches profiles", async () => {
	const { graph, api } = apiWith();
	const first = await api.getUserInfo("444555666");
	assert.deepEqual(first["444555666"], {
		name: "Test User",
		firstName: "Test",
		lastName: "User",
		vanity: null,
		thumbSrc: "https://example.com/pic.jpg",
		profileUrl: null,
		gender: null,
		type: "user",
		isFriend: false,
		isBirthday: false
	});
	const both = await api.getUserInfo(["444555666", "777888999"]);
	assert.equal(Object.keys(both).length, 2);
	// 444555666 was cached: only 2 Graph calls for 3 lookups.
	assert.equal(graph.calls.getProfile.length, 2);
});

test("getUserInfo composes the name when the Graph node has no name field", async () => {
	const graph = stubGraph();
	graph.getProfile = async () => ({ first_name: "Only", last_name: "First", profile_pic: null });
	const api = createPageApi({ graph, pageId: "1" });
	const info = await api.getUserInfo("9");
	assert.equal(info["9"].name, "Only First");
});

test("getThreadInfo returns the shape threadsData.create expects", async () => {
	const { api } = apiWith();
	const info = await api.getThreadInfo("444555666");
	assert.equal(info.threadID, "444555666");
	assert.equal(info.threadName, "Test User");
	assert.equal(info.threadType, 1); // 1:1, so isGroup is false
	assert.deepEqual(info.adminIDs, []);
	assert.deepEqual(info.nicknames, {});
	assert.equal(info.userInfo.length, 2);
	assert.equal(info.userInfo[0].id, "444555666");
	assert.equal(info.userInfo[0].name, "Test User");
	assert.equal(info.userInfo[1].id, "111222333");
	assert.equal(info.userInfo[1].name, "Test Page");
	assert.equal(info.imageSrc, "https://example.com/pic.jpg");
});

test("getCurrentUserID returns the Page ID and follows setPageId", () => {
	const { api } = apiWith();
	assert.equal(api.getCurrentUserID(), "111222333");
	api.setPageId("999888777");
	assert.equal(api.getCurrentUserID(), "999888777");
});

test("getCurrentUserID is empty before the Page ID is known", () => {
	const api = createPageApi({ graph: stubGraph() });
	assert.equal(api.getCurrentUserID(), "");
});

test("setMessageReaction maps emoji to reaction names", async () => {
	const { graph, api } = apiWith();
	await api.setMessageReaction("❤️", "m_1");
	await api.setMessageReaction("👍", "m_2");
	await api.setMessageReaction("😂", "m_3");
	await api.setMessageReaction("love", "m_4"); // names pass through
	await api.setMessageReaction("🎉", "m_5"); // unknown emoji -> like
	assert.deepEqual(graph.calls.react, [
		{ id: "m_1", reaction: "love" },
		{ id: "m_2", reaction: "like" },
		{ id: "m_3", reaction: "haha" },
		{ id: "m_4", reaction: "love" },
		{ id: "m_5", reaction: "like" }
	]);
});

test("setMessageReaction with an empty emoji removes the reaction", async () => {
	const { graph, api } = apiWith();
	await api.setMessageReaction("", "m_1");
	assert.deepEqual(graph.calls.unreact, ["m_1"]);
});

test("markAsRead and sendTypingIndicator use sender actions", async () => {
	const { graph, api } = apiWith();
	await api.markAsRead("444555666");
	await api.sendTypingIndicator(true, "444555666");
	await api.sendTypingIndicator(false, "444555666");
	assert.deepEqual(graph.calls.senderAction, [
		{ id: "444555666", action: "mark_seen" },
		{ id: "444555666", action: "typing_on" },
		{ id: "444555666", action: "typing_off" }
	]);
});

test("markAsReadAll is a silent no-op and setOptions does nothing", async () => {
	const { graph, api } = apiWith();
	assert.equal(await api.markAsReadAll(), true);
	assert.equal(api.setOptions({ logLevel: "silent" }), undefined);
	assert.equal(graph.calls.senderAction.length, 0);
});

test("unsupported methods reject with a clear named error", async () => {
	const { api } = apiWith();
	for (const [method, args] of [
		["unsendMessage", ["m_1"]],
		["removeUserFromGroup", ["1", "2"]],
		["addUserToGroup", ["1", "2"]],
		["changeNickname", ["x", "1", "2"]],
		["changeThreadColor", ["1", "2"]],
		["setTitle", ["t", "1"]],
		["changeThreadEmoji", ["😀", "1"]],
		["changeGroupImage", [null, "1"]],
		["getThreadList", [10, null, ["INBOX"]]],
		["getFriendsList", []],
		["getThreadHistory", ["1"]],
		["editMessage", ["x", "m_1"]],
		["changeAvatar", [null]]
	]) {
		await assert.rejects(
			() => api[method](...args),
			(err) => {
				assert.ok(err instanceof PageTransportError, `${method} should throw PageTransportError`);
				assert.match(err.message, new RegExp(`api\\.${method} is not supported`));
				return true;
			}
		);
	}
});

test("unknown api methods fail with a clear named error, not a TypeError", async () => {
	const { api } = apiWith();
	await assert.rejects(
		() => api.someFutureMethod("x"),
		(err) => {
			assert.ok(err instanceof PageTransportError);
			assert.match(err.message, /api\.someFutureMethod is not supported/);
			return true;
		}
	);
});

test("detectAttachmentType maps extensions and URLs", () => {
	assert.equal(detectAttachmentType("a.jpg"), "image");
	assert.equal(detectAttachmentType("https://x/y.PNG?size=1"), "image");
	assert.equal(detectAttachmentType("clip.mp4"), "video");
	assert.equal(detectAttachmentType("song.MP3"), "audio");
	assert.equal(detectAttachmentType("doc.pdf"), "file");
	assert.equal(detectAttachmentType("noext"), "file");
	assert.equal(detectAttachmentType(""), "file");
	assert.equal(detectAttachmentType(null), "file");
});

test("sniffAttachmentType reads magic bytes", () => {
	assert.equal(sniffAttachmentType(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0])), "image");
	assert.equal(sniffAttachmentType(Buffer.from([0x47, 0x49, 0x46, 0x38])), "image");
	assert.equal(sniffAttachmentType(Buffer.from("....ftypisom....")), "video");
	assert.equal(sniffAttachmentType(Buffer.from([0x49, 0x44, 0x33, 0x04])), "audio");
	assert.equal(sniffAttachmentType(Buffer.from("hello world")), "file");
	assert.equal(sniffAttachmentType(Buffer.alloc(2)), "file");
});

test("emojiToReaction maps names, emoji, and unknown input", () => {
	assert.equal(emojiToReaction("love"), "love");
	assert.equal(emojiToReaction("😮"), "wow");
	assert.equal(emojiToReaction("😡"), "angry");
	assert.equal(emojiToReaction("🎉"), "like");
	assert.equal(emojiToReaction(""), "like");
	assert.equal(emojiToReaction(null), "like");
});
