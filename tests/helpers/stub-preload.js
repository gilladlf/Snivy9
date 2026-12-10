"use strict";
// tests/helpers/stub-preload.js
//
// Preload for running scripts that need the module stubs but cannot
// install them itself — tests/mqtt-perf-harness.js. Usage:
//   node -r ./tests/helpers/stub-preload.js tests/mqtt-perf-harness.js --label after
require("./stub-deps").installStubs();
