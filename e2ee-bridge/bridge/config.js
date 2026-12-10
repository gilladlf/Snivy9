'use strict';

/**
 * Configuration for the messenger-e2ee-bridge.
 *
 * All settings come from environment variables (optionally loaded from a
 * .env file by server.js / scripts/unlock.js via loadDotEnvFile).
 *
 *   BRIDGE_PORT          HTTP API port (default 8083)
 *   BRIDGE_HOST          HTTP API bind host (default 127.0.0.1 — local only)
 *   BRIDGE_API_KEY       REQUIRED. Shared secret for the x-api-key header.
 *                        Generate one with: node scripts/generate-key.js
 *   BRIDGE_PROFILE_DIR   Persistent Chromium profile dir (default ./profile).
 *                        The E2EE device keys live here — back it up, never delete it.
 *   BRIDGE_SESSION_FILE  Playwright cookie export (default ./session.json).
 *                        Optional at runtime if the profile is already logged in.
 *   BRIDGE_HEADLESS      "true" (default) or "false". Headed mode is more
 *                        reliable for first login / PIN entry (see driver.js).
 *   BRIDGE_BASE_URL      Messenger web origin (default https://www.facebook.com —
 *                        the .facebook.com session cookies only apply there;
 *                        messenger.com is a different registrable domain and
 *                        SSO did not carry the session over, proven live
 *                        2026-11-21). The inbox is <origin>/messages on
 *                        facebook.com, <origin>/ on messenger.com.
 *   BRIDGE_PIN           Optional 6-digit secure-storage PIN for the one-shot
 *                        automatic unlock (see bridge/autoUnlock.js). When set
 *                        and valid, the bridge submits it once when a PIN is
 *                        required; after one attempt (success or rejection) a
 *                        marker file blocks further auto-attempts until a
 *                        human deletes it. The PIN is never logged. The value
 *                        lives in .env by the owner's explicit choice — the
 *                        repo must stay private (see docs/SETUP.md).
 *   BRIDGE_WATCH_THREAD_ID
 *                        Optional Facebook thread id (digits only) of the one
 *                        E2EE conversation the bridge should watch. The
 *                        watcher only sees the thread the browser page is
 *                        currently showing; on startup the driver lands on
 *                        the inbox list (/messages), where no thread is open
 *                        and messagesSeen stays 0 forever — the bot then
 *                        never replies in the inbox. When set, the bridge
 *                        opens /messages/e2ee/t/<id> after login, before the
 *                        watcher starts, so new messages in that thread are
 *                        seen from the start. Get the id from the chat URL
 *                        in a browser: facebook.com/messages/e2ee/t/<id>.
 *                        Omit it to keep the old behaviour (watch whatever
 *                        thread the page happens to be on — usually none).
 *                        One thread only; other E2EE threads stay unseen.
 */

const fs = require('node:fs');

const DEFAULTS = Object.freeze({
  port: 8083,
  host: '127.0.0.1',
  profileDir: './profile',
  sessionFile: './session.json',
  headless: true,
  baseUrl: 'https://www.facebook.com',
});

const MIN_API_KEY_LENGTH = 16;

function parseBool(raw, name) {
  const value = String(raw).trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be 'true' or 'false' (got "${raw}")`);
}

function parsePort(raw) {
  const port = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`BRIDGE_PORT must be an integer between 1 and 65535 (got "${raw}")`);
  }
  return port;
}

function parseBaseUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    throw new Error(`BRIDGE_BASE_URL must be a valid https URL (got "${raw}")`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`BRIDGE_BASE_URL must be a valid https URL (got "${raw}")`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

function loadConfig(env = process.env) {
  const apiKey = String(env.BRIDGE_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('BRIDGE_API_KEY is required — generate one with `node scripts/generate-key.js` and set it in .env');
  }
  if (apiKey === 'REPLACE_ME') {
    throw new Error('BRIDGE_API_KEY is still the placeholder value REPLACE_ME — generate a real key with `node scripts/generate-key.js`');
  }
  if (apiKey.length < MIN_API_KEY_LENGTH) {
    throw new Error(`BRIDGE_API_KEY is too short (minimum ${MIN_API_KEY_LENGTH} characters)`);
  }

  const port = env.BRIDGE_PORT !== undefined && env.BRIDGE_PORT !== ''
    ? parsePort(env.BRIDGE_PORT)
    : DEFAULTS.port;
  const host = env.BRIDGE_HOST !== undefined && env.BRIDGE_HOST !== ''
    ? String(env.BRIDGE_HOST).trim()
    : DEFAULTS.host;
  if (!host) throw new Error('BRIDGE_HOST must not be empty');
  const profileDir = env.BRIDGE_PROFILE_DIR !== undefined && env.BRIDGE_PROFILE_DIR !== ''
    ? String(env.BRIDGE_PROFILE_DIR).trim()
    : DEFAULTS.profileDir;
  if (!profileDir) throw new Error('BRIDGE_PROFILE_DIR must not be empty');
  const sessionFile = env.BRIDGE_SESSION_FILE !== undefined && env.BRIDGE_SESSION_FILE !== ''
    ? String(env.BRIDGE_SESSION_FILE).trim()
    : DEFAULTS.sessionFile;
  if (!sessionFile) throw new Error('BRIDGE_SESSION_FILE must not be empty');
  const headless = env.BRIDGE_HEADLESS !== undefined && env.BRIDGE_HEADLESS !== ''
    ? parseBool(env.BRIDGE_HEADLESS, 'BRIDGE_HEADLESS')
    : DEFAULTS.headless;
  const baseUrl = env.BRIDGE_BASE_URL !== undefined && env.BRIDGE_BASE_URL !== ''
    ? parseBaseUrl(env.BRIDGE_BASE_URL)
    : DEFAULTS.baseUrl;
  const watchThreadId = env.BRIDGE_WATCH_THREAD_ID !== undefined && env.BRIDGE_WATCH_THREAD_ID !== ''
    ? String(env.BRIDGE_WATCH_THREAD_ID).trim()
    : null;
  if (watchThreadId !== null && !/^\d+$/.test(watchThreadId)) {
    throw new Error(`BRIDGE_WATCH_THREAD_ID must be a numeric thread id (got "${env.BRIDGE_WATCH_THREAD_ID}")`);
  }

  return Object.freeze({ port, host, profileDir, sessionFile, apiKey, headless, baseUrl, watchThreadId });
}

/**
 * Minimal .env parser (no dependency). Supports KEY=VALUE lines, full-line
 * comments (#), blank lines, and single/double-quoted values. No variable
 * expansion, no inline comments.
 */
function parseDotEnv(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

/**
 * Load a .env file into `env` (defaults to process.env). By default
 * existing keys are never overwritten — real environment variables win
 * over the file. Pass `{ overwrite: true }` to make the FILE win: every
 * key the file sets replaces the inherited value.
 *
 * Why overwrite exists: the bridge is spawned by the bot launcher under
 * pm2, which reuses the environment captured at `pm2 start` on every
 * `pm2 restart` (pm2 itself prints "Use --update-env"). A stale
 * BRIDGE_SESSION_FILE inherited that way silently defeated the .env file
 * — the bridge logged "no session file found" while session.json existed
 * at the configured path, and editing .env had no effect. server.js loads
 * the bridge's own .env with overwrite:true so the file is authoritative
 * for the bridge's own settings. Keys the file does NOT set are left
 * alone, so intentional env-var configuration of other keys still works.
 * Returns the list of keys that were set from the file.
 * Missing file → [].
 */
function loadDotEnvFile(filePath, env = process.env, { overwrite = false } = {}) {
  if (!fs.existsSync(filePath)) return [];
  const parsed = parseDotEnv(fs.readFileSync(filePath, 'utf8'));
  const loaded = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (overwrite || env[key] === undefined) {
      env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}

module.exports = { DEFAULTS, MIN_API_KEY_LENGTH, loadConfig, parseDotEnv, loadDotEnvFile };
