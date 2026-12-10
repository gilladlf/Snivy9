'use strict';

// Minimal .env reader: returns the value of one KEY from a KEY=VALUE file.
// Comments (#...) and blank lines are skipped; surrounding quotes stripped.
// Returns undefined when the file or the key is missing — never throws.

const fs = require("fs");

function readEnvValue(filePath, key) {
	try {
		const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
		for (let line of lines) {
			line = line.trim();
			if (!line || line.startsWith("#"))
				continue;
			if (line.startsWith("export "))
				line = line.slice(7).trim();
			const eq = line.indexOf("=");
			if (eq === -1)
				continue;
			if (line.slice(0, eq).trim() !== key)
				continue;
			let value = line.slice(eq + 1).trim();
			if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
				value = value.slice(1, -1);
			return value;
		}
	}
	catch {
		// missing or unreadable file — caller treats it as "not configured"
	}
	return undefined;
}

module.exports = { readEnvValue };
