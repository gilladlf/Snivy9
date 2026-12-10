#!/usr/bin/env node
'use strict';

// Converts the GoatBot's account.txt (fbstate) into the bridge's session.json.
// The bridge logs in as the SAME bot account, so the bot's own live session
// cookies are exactly what it needs — no manual cookie export from a browser.
//
//   node scripts/account-to-session.js <account.txt path> [session.json path]
//
// Reads only local files; nothing leaves the machine. Accepts both account.txt
// formats the bot accepts: JSON cookie array (entries use `name` or `key`) and
// plain cookie string (k=v; k2=v2). `#` comment lines are stripped first,
// same as the bot's own loader.
//
// Output shape matches session.json.example: {"cookies": [{name, value,
// domain, path, httpOnly, secure, sameSite}]}. Domains are normalized to a
// leading dot (facebook.com -> .facebook.com) — the bridge accepts
// .facebook.com / .messenger.com. Exits non-zero when c_user or xs is missing.
const fs = require('node:fs');

const WANTED = ['c_user', 'xs', 'datr', 'fr', 'sb', 'i_user'];

// Playwright's addCookies accepts only 'Strict' | 'Lax' | 'None' (capitalized).
// Cookie exports use other spellings ('no_restriction', 'unspecified',
// lowercase). Mirror of normalizeSameSite in bridge/session.js — kept inline
// so this script stays self-contained. Unknown/missing defaults to 'None'.
function normalizeSameSite(value) {
	const v = String(value || '').toLowerCase();
	if (v === 'strict') return 'Strict';
	if (v === 'lax') return 'Lax';
	return 'None';
}

function parseAccount(raw) {
	const cleaned = raw.split('\n').filter(l => !l.trim().startsWith('#')).join('\n').trim();
	if (!cleaned)
		throw new Error('account file is empty');
	if (cleaned.startsWith('[')) {
		const arr = JSON.parse(cleaned);
		if (!Array.isArray(arr))
			throw new Error('expected a JSON cookie array');
		return arr.map(c => ({
			name: c.name || c.key,
			value: c.value,
			domain: c.domain || '.facebook.com',
			path: c.path || '/',
			httpOnly: c.httpOnly !== false,
			secure: c.secure !== false,
			sameSite: normalizeSameSite(c.sameSite)
		}));
	}
	// Cookie-string fallback: k=v; k2=v2
	return cleaned.split(';').map(p => p.trim()).filter(Boolean).map(p => {
		const i = p.indexOf('=');
		if (i < 0)
			throw new Error(`bad cookie segment: ${p.slice(0, 20)}`);
		return {
			name: p.slice(0, i).trim(),
			value: p.slice(i + 1).trim(),
			domain: '.facebook.com',
			path: '/',
			httpOnly: true,
			secure: true,
			sameSite: 'None'
		};
	});
}

function main() {
	const [, , inPath, outPath = './session.json'] = process.argv;
	if (!inPath) {
		console.error('Usage: node scripts/account-to-session.js <account.txt> [session.json]');
		process.exit(2);
	}

	let cookies;
	try {
		cookies = parseAccount(fs.readFileSync(inPath, 'utf8'))
			.filter(c => c.name && WANTED.includes(c.name) && c.value)
			.map(c => ({
				...c,
				domain: c.domain.startsWith('.') ? c.domain : '.' + c.domain
			}));
	} catch (err) {
		console.error(`Failed to read ${inPath}: ${err.message}`);
		process.exit(1);
	}

	const names = cookies.map(c => c.name);
	for (const required of ['c_user', 'xs']) {
		if (!names.includes(required)) {
			console.error(`Missing required cookie "${required}" in ${inPath} — the bridge cannot start a session without it.`);
			process.exit(1);
		}
	}

	fs.writeFileSync(outPath, JSON.stringify({ cookies }, null, 2) + '\n');
	console.log(`Wrote ${cookies.length} cookies (${names.join(', ')}) to ${outPath}`);
}

if (require.main === module) main();

module.exports = { parseAccount, normalizeSameSite };
