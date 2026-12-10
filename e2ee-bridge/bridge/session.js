'use strict';

/**
 * Session cookie file handling.
 *
 * The bridge can seed the browser context with cookies exported from a
 * logged-in messenger.com browser profile (Playwright cookie format).
 * Expected shape: a JSON array of cookie objects, or {"cookies": [...]}.
 *
 * SECURITY: cookie values are credentials. This module never logs them —
 * error messages mention cookie NAMES only. Placeholder values are rejected
 * so an unedited session.json.example can never be used by accident.
 */

const fs = require('node:fs');

const REQUIRED_COOKIE_NAMES = ['c_user', 'xs'];
const PLACEHOLDER_VALUE = 'REPLACE_WITH_REAL_VALUE';

function isAllowedDomain(domain) {
  const d = String(domain || '').toLowerCase();
  return d === 'facebook.com' || d === 'messenger.com'
    || d.endsWith('.facebook.com') || d.endsWith('.messenger.com');
}

// Playwright's addCookies accepts only 'Strict' | 'Lax' | 'None' (capitalized).
// Cookie exports (Cookie-Editor, browser devtools, fbstate files) use other
// spellings: 'no_restriction', 'unspecified', lowercase 'lax'/'strict'/'none'.
// Map them; anything unknown (incl. missing) defaults to 'None' — these are
// Secure cross-site session cookies, and 'None' is what the bridge generates.
// (Mirrored in scripts/account-to-session.js so generated files are correct
// too; this loader is the choke point for files already on disk.)
function normalizeSameSite(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'strict') return 'Strict';
  if (v === 'lax') return 'Lax';
  return 'None'; // 'none', 'no_restriction', 'unspecified', missing, garbage
}

/**
 * Pure validation. Returns { ok, errors } — errors name cookies, never values.
 */
function validateCookies(cookies) {
  const errors = [];
  if (!Array.isArray(cookies)) {
    return { ok: false, errors: ['session cookies must be a JSON array'] };
  }
  if (cookies.length === 0) errors.push('session cookie list is empty');
  const seen = new Set();
  for (const cookie of cookies) {
    if (!cookie || typeof cookie !== 'object' || Array.isArray(cookie)) {
      errors.push('each cookie must be an object');
      continue;
    }
    if (typeof cookie.name !== 'string' || !cookie.name) {
      errors.push('cookie is missing a name');
      continue;
    }
    if (typeof cookie.value !== 'string' || !cookie.value) {
      errors.push(`cookie "${cookie.name}" is missing a value`);
      continue;
    }
    if (cookie.value === PLACEHOLDER_VALUE) {
      errors.push(`cookie "${cookie.name}" still has the placeholder value — replace it with the real cookie value`);
      continue;
    }
    if (typeof cookie.domain !== 'string' || !cookie.domain) {
      errors.push(`cookie "${cookie.name}" is missing a domain`);
      continue;
    }
    if (typeof cookie.path !== 'string' || !cookie.path) {
      errors.push(`cookie "${cookie.name}" is missing a path`);
      continue;
    }
    if (isAllowedDomain(cookie.domain)) seen.add(cookie.name);
  }
  for (const name of REQUIRED_COOKIE_NAMES) {
    if (!seen.has(name)) {
      errors.push(`missing required cookie "${name}" for .facebook.com or .messenger.com`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Load and validate the session cookie file. Throws on missing file
 * (err.code === 'ENOENT'), invalid JSON, wrong shape, or failed validation.
 */
function loadSessionCookies(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      const wrapped = new Error(
        `session file not found: ${filePath} — export cookies from a logged-in messenger.com browser profile (see docs/SETUP.md)`,
      );
      wrapped.code = 'ENOENT';
      throw wrapped;
    }
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`session file ${filePath} is not valid JSON: ${err.message}`);
  }
  const cookies = Array.isArray(parsed) ? parsed : parsed && parsed.cookies;
  if (!Array.isArray(cookies)) {
    throw new Error(`session file ${filePath} must be a JSON array of cookies or an object with a "cookies" array`);
  }
  const { ok, errors } = validateCookies(cookies);
  if (!ok) {
    throw new Error(`invalid session file ${filePath}: ${errors.join('; ')}`);
  }
  // Normalize sameSite for Playwright (see normalizeSameSite) — a raw export
  // value like 'no_restriction' would otherwise fail addCookies at launch.
  return cookies.map((c) => ({ ...c, sameSite: normalizeSameSite(c.sameSite) }));
}

/** Example session content with OBVIOUSLY FAKE placeholder values. */
function sessionExample() {
  const cookie = (name) => ({
    name,
    value: PLACEHOLDER_VALUE,
    domain: '.facebook.com',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'None',
  });
  return { cookies: [cookie('c_user'), cookie('xs'), cookie('datr'), cookie('sb')] };
}

function writeSessionExample(filePath) {
  fs.writeFileSync(filePath, JSON.stringify(sessionExample(), null, 2) + '\n', 'utf8');
}

module.exports = {
  loadSessionCookies,
  validateCookies,
  normalizeSameSite,
  sessionExample,
  writeSessionExample,
  REQUIRED_COOKIE_NAMES,
  PLACEHOLDER_VALUE,
};
