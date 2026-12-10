"use strict";
// tests/helpers/extract.js
//
// Extract a top-level `function name(...) {...}` from a source file and
// evaluate it in isolation. Used for pure functions that live inside
// modules with heavy require-time side effects (handlerEvents.js loads
// SpamTracker/CooldownManager singletons; sendMessage.js loads the whole
// Ariyan utils tree). The extracted code is the REAL function source —
// tests fail if the source changes shape, which is the point.
//
// Adopted from the core agent's ad-hoc /tmp/test-handlers.js approach.

const fs = require("fs");

function extractFunction(source, name) {
	const start = source.indexOf(`function ${name}(`);
	if (start === -1) throw new Error(`function ${name} not found in source`);
	let i = source.indexOf("{", start);
	let depth = 0;
	let inString = null; // "'", '"', "`"
	let escaped = false;
	for (; i < source.length; i++) {
		const ch = source[i];
		if (inString) {
			if (escaped) { escaped = false; continue; }
			if (ch === "\\") { escaped = true; continue; }
			if (ch === inString) inString = null;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") { inString = ch; continue; }
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error(`unbalanced braces in ${name}`);
}

/**
 * Evaluate an extracted function declaration with the given free
 * variables bound. `deps` maps free-variable names to values.
 * Returns the function.
 */
function evalFunction(source, name, deps = {}) {
	const src = extractFunction(source, name);
	const names = Object.keys(deps);
	const values = names.map((k) => deps[k]);
	const factory = new Function(...names, `${src}; return ${name};`);
	return factory(...values);
}

function readSource(relativePath) {
	return fs.readFileSync(require("path").join(__dirname, "..", "..", relativePath), "utf8");
}

module.exports = { extractFunction, evalFunction, readSource };
