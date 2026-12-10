"use strict";
// tests/e2e/loader-smoke.test.js
//
// Adopts tests/loader-smoke.js (parallel agent's standalone loader smoke
// test — NOT duplicated here): runs it as a child process and asserts it
// exits 0 with zero failures. It requires every command/event/handler
// module plus the login loader, the DB controller, the Ariyan API modules
// and the dashboard, with stubbed third-party deps and duplicate
// name/alias checks.
const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { spawn } = require("child_process");

const { ROOT } = require("../helpers/globals");

test("loader-smoke passes: every module loads, no failures", { timeout: 120000 }, async () => {
	const { code, stdout, stderr } = await new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[path.join(ROOT, "tests", "loader-smoke.js")],
			{ cwd: ROOT, timeout: 100000, env: { ...process.env, NODE_ENV: "test" } }
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => { stdout += d; });
		child.stderr.on("data", (d) => { stderr += d; });
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
	assert.strictEqual(code, 0, `loader-smoke must exit 0 (stdout: ${stdout.slice(0, 2000)}; stderr: ${stderr.slice(0, 2000)})`);
	const summary = stdout.match(/loader-smoke: checked=(\d+) commands=(\d+) failures=(\d+) warnings=(\d+)/);
	assert.ok(summary, `loader-smoke must print its summary line, got: ${stdout.slice(0, 500)}`);
	const checked = Number(summary[1]);
	const commands = Number(summary[2]);
	const failures = Number(summary[3]);
	const warnings = Number(summary[4]);
	assert.strictEqual(failures, 0, "loader-smoke failures must be 0");
	assert.strictEqual(warnings, 0, "loader-smoke warnings must be 0");
	assert.ok(checked >= 120, `loader-smoke must check >=120 modules, checked ${checked}`);
	assert.ok(commands >= 100, `loader-smoke must find >=100 commands, found ${commands}`);
	console.log(`loader-smoke: checked=${checked} commands=${commands} failures=0 warnings=0`);
});
