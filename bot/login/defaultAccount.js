"use strict";
// bot/login/defaultAccount.js
//
// Embedded default account.txt — account.txt SHIPS in the repo (placeholders
// only); the bot only auto-creates it from this template if the file is
// missing (bot/login/login.js). The template documents the 4 accepted cookie formats plus the
// security note; it contains no real credentials (only "..." placeholders).
//
// This module has zero dependencies so tests can require it without stubs.
const fs = require("fs");

const accountTemplate = `# Goat-Bot-V2 account file — COOKIE-ONLY login.
# Paste your Facebook session (fbstate) below, in ONE of these formats.
# Delete these comment lines first — the first non-comment content is read as the account.
#
# 1. JSON cookie array (recommended — export with a cookie-export extension):
#    [{"key":"c_user","value":"...","domain":"facebook.com","path":"/","hostOnly":false},
#     {"key":"xs","value":"...","domain":"facebook.com","path":"/","hostOnly":false}]
#    Only these keys are kept: c_user, xs, datr, fr, sb, i_user.
#
# 2. Cookie string:
#    c_user=...; xs=...; datr=...; fr=...; sb=...
#
# 3. Netscape cookie file (tab-separated, as exported by browsers):
#    .facebook.com	TRUE	/	TRUE	<expiry>	c_user	...
#
# 4. Full-permission token (starts with EAAAA...):
#    EAAAA...
#
# SECURITY: this shipped file holds only "..." placeholders. Once you paste real
# cookies, never commit or push this file from the VPS and never paste it into
# chats or screenshots — it is a live Facebook session.
# Email/password login is NOT supported — export cookies from a logged-in browser.
`;

/**
 * Create account.txt from the embedded template if it does not exist.
 * @returns {boolean} true when the file was created, false when it already existed.
 */
function createAccountFile(dirAccount) {
	if (fs.existsSync(dirAccount))
		return false;
	fs.writeFileSync(dirAccount, accountTemplate);
	return true;
}

module.exports = { accountTemplate, createAccountFile };
