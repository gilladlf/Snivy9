"use strict";
// tests/unit/e2ee-detect.test.js
//
// isE2EEThread detection (Ariyan/src/apis/isE2EEThread.js) with a mocked api
// + real SimpleCache: 10 probe scenarios + 6 cache-helper assertions.
// Re-created in the repo from the core agent's ad-hoc /tmp/test-e2ee.js.
//
// NOTE: there is no NKX round-trip test — the custom `.NKX-E2EE|`
// module was DELETED from this tree (CHANGES.md §2), so there is nothing
// to round-trip. E2EE_VERDICT.md §1 suggested one before the deletion.
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const { installStubs, withUnrefedTimers } = require("../helpers/stub-deps");
installStubs();
const { ROOT } = require("../helpers/globals");

const SimpleCache = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "utils", "cache.js")));
const factory = withUnrefedTimers(() => require(path.join(ROOT, "Ariyan", "src", "apis", "isE2EEThread.js")));
const { getCachedE2EE, markE2EE } = factory;

function makeCtx() {
	return { cache: new SimpleCache() };
}

test("cache helpers: 6 assertions", () => {
	const ctx = makeCtx();
	assert.strictEqual(getCachedE2EE(ctx, "1"), null, "miss -> null");
	markE2EE(ctx, "1", true);
	assert.strictEqual(getCachedE2EE(ctx, "1"), true);
	markE2EE(ctx, "2", false);
	assert.strictEqual(getCachedE2EE(ctx, "2"), false);
	markE2EE(ctx, "3", null);
	assert.strictEqual(getCachedE2EE(ctx, "3"), null, "unknown is cached as unknown, still reads null");
	assert.strictEqual(getCachedE2EE(null, "1"), null, "no ctx -> null");
	assert.strictEqual(getCachedE2EE({}, "1"), null, "no cache -> null");
});

const scenarios = [
	{
		name: "group thread -> false, no history probe",
		info: { isGroup: true },
		history: null, historyCalls: 0, want: false
	},
	{
		name: "1:1 with text -> false",
		info: { isGroup: false, canReply: true },
		history: [{ type: "message", body: "hello", attachments: [] }], want: false
	},
	{
		name: "1:1 with attachment-only -> false",
		info: { isGroup: false, canReply: true },
		history: [{ type: "message", body: "", attachments: [{ type: "photo" }] }], want: false
	},
	{
		name: "1:1 empty body + no attachments -> true (likely E2EE)",
		info: { isGroup: false, canReply: true },
		history: [{ type: "message", body: "", attachments: [] }], want: true
	},
	{
		name: "1:1 no messages -> null",
		info: { isGroup: false, canReply: true },
		history: [], want: null
	},
	{
		name: "1:1 latest is log event -> null",
		info: { isGroup: false, canReply: true },
		history: [{ type: "event" }], want: null
	},
	{
		name: "1:1 cannotReplyReason mentions encryption -> true (no probe)",
		info: { isGroup: false, canReply: false, cannotReplyReason: "ENCRYPTED_THREAD" },
		history: null, historyCalls: 0, want: true
	},
	{
		name: "1:1 cannotReplyReason unrelated -> falls through to probe",
		info: { isGroup: false, canReply: false, cannotReplyReason: "BLOCKED" },
		history: [{ type: "message", body: "hi", attachments: [] }], want: false
	},
	{
		name: "getThreadInfo throws -> null, never throws",
		info: new Error("boom"), history: null, want: null
	},
	{
		name: "getThreadHistory throws -> null, never throws",
		info: { isGroup: false, canReply: true },
		history: new Error("boom"), want: null
	}
];

for (const s of scenarios) {
	test(`isE2EEThread: ${s.name}`, async () => {
		const ctx = makeCtx();
		let historyCalls = 0;
		const api = {
			getThreadInfo: async () => {
				if (s.info instanceof Error) throw s.info;
				return s.info;
			},
			getThreadHistory: async () => {
				historyCalls++;
				if (s.history instanceof Error) throw s.history;
				return s.history;
			}
		};
		const isE2EEThread = factory(null, api, ctx);
		const got = await isE2EEThread("123");
		assert.strictEqual(got, s.want, `got ${got}`);
		if (s.historyCalls !== undefined)
			assert.strictEqual(historyCalls, s.historyCalls, "history calls");
		// Second call must come from cache (no extra history call) — this
		// caught the cached-unknown re-probe bug during development.
		const before = historyCalls;
		const got2 = await isE2EEThread("123");
		assert.strictEqual(got2, s.want, "cached repeat");
		assert.strictEqual(historyCalls, before, "repeat must not re-probe");
	});
}
