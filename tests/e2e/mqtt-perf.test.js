"use strict";
// tests/e2e/mqtt-perf.test.js
//
// Adopts tests/mqtt-perf-harness.js (parallel agent's mocked listen-path
// performance harness — NOT duplicated here): runs it as a child process
// with the module stubs preloaded (it needs `mqtt` + the bot's utils,
// which are stubbed because there is no node_modules), then asserts the
// results file is well-formed and reports the numbers.
//
// The harness uses FIXED fake network delays (100 ms photo resolve,
// 300 ms getSeqID), so absolute numbers are synthetic — the DELTA between
// runs is what matters. This test therefore asserts structure, not
// thresholds, except the first-message thread-info fetch count, which is
// a real regression guard (create + refresh = 2; more means a new fetch
// was added to the first-message path).
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const { ROOT } = require("../helpers/globals");

function runHarness(label, cwd) {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[
				"-r", path.join(ROOT, "tests", "helpers", "stub-preload.js"),
				path.join(ROOT, "tests", "mqtt-perf-harness.js"),
				"--label", label
			],
			{ cwd, timeout: 120000, env: { ...process.env, NODE_ENV: "test" } }
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => { stdout += d; });
		child.stderr.on("data", (d) => { stderr += d; });
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

test("mqtt-perf-harness runs under stubs and reports A-D", { timeout: 150000 }, async () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goat-perf-"));
	try {
		const { code, stdout, stderr } = await runHarness("suite", tmp);
		assert.strictEqual(code, 0, `harness must exit 0 (stderr: ${stderr.slice(0, 2000)})`);
		const resultsFile = path.join(tmp, "perf-results-suite.json");
		assert.ok(fs.existsSync(resultsFile), "harness must write perf-results-suite.json");
		const results = JSON.parse(fs.readFileSync(resultsFile, "utf8"));
		assert.strictEqual(results.error, undefined, `harness reported an error: ${results.error}`);
		assert.deepStrictEqual(results.delays, { getSeqID: 300, resolvePhotoUrl: 100, create: 100 });

		const { A, B, C, D } = results.tests;
		assert.ok(A && Array.isArray(A.times) && A.times.length === 3, "A: 3 photo-resolve runs");
		assert.ok(typeof A.median === "number");
		assert.ok(B && Array.isArray(B.times) && B.times.length === 3, "B: 3 check-data runs");
		assert.ok(typeof B.median === "number");
		assert.ok(C && typeof C.coldMs === "number" && typeof C.resumeMs === "number", "C: cold + resume timings");
		assert.ok(["/messenger_sync_create_queue", "/messenger_sync_get_diffs"].includes(C.coldTopic));
		assert.ok(["/messenger_sync_create_queue", "/messenger_sync_get_diffs"].includes(C.resumeTopic));
		assert.ok(D && Array.isArray(D.d1Times) && D.d1Times.length === 3, "D: 3 dispatch runs");
		assert.ok(typeof D.d1Median === "number");
		assert.ok(Number.isInteger(D.firstMessageThreadInfoFetches),
			"D: first-message fetch count is a number");
		assert.ok(D.firstMessageThreadInfoFetches <= 2,
			`D: first message must cost at most 2 thread-info fetches, got ${D.firstMessageThreadInfoFetches}`);

		// Report the numbers (visible in the test output, not asserted —
		// they are synthetic-delay measurements, the delta is what matters).
		console.log("mqtt-perf A (3-photo parseDelta median ms):", A.median, "times:", A.times);
		console.log("mqtt-perf B (new thread+user check ms):", B.median, "times:", B.times);
		console.log("mqtt-perf C (cold ms / resume ms / resumed):", C.coldMs, C.resumeMs, C.resumed);
		console.log("mqtt-perf D (dispatch median ms / first-msg fetches):", D.d1Median, D.firstMessageThreadInfoFetches);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
