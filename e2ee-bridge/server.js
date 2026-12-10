'use strict';

/**
 * messenger-e2ee-bridge — local HTTP API (zero-dependency, node:http).
 *
 * Endpoints (all /v1/* require header `x-api-key: <BRIDGE_API_KEY>`):
 *
 *   GET  /health            Open. {ok, status, loggedIn, e2eeReady, uptime}
 *   GET  /v1/status         {ok, loggedIn, e2eeReady, pinRequired, threads, messagesSeen}
 *   GET  /v1/debug          {ok, state, url, title, selectors} — live page state for login diagnosis
 *   POST /v1/send           {threadId, text} → {ok, messageId, threadId, e2ee}
 *   GET  /v1/messages?since=<id>&limit=<n> → {ok, messages: [...]}
 *   POST /v1/pin            {pin} → {ok, pinRequired} (max 3 failed attempts,
 *                           then the bridge must be restarted — wrong PINs
 *                           can lock secure storage)
 *
 * Error bodies: {ok:false, code, message}. Codes: BAD_REQUEST (400),
 * UNAUTHORIZED (401), THREAD_NOT_FOUND (404), NOT_E2EE (422),
 * PIN_ATTEMPTS_EXCEEDED (429), NOT_LOGGED_IN (503), BRIDGE_NOT_READY (503),
 * SEND_TIMEOUT (504), INTERNAL (500).
 *
 * The API binds 127.0.0.1 by default (BRIDGE_HOST override) and refuses to
 * start without BRIDGE_API_KEY. The browser is started in the background:
 * the API keeps serving /health even if the browser fails to start.
 */

const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { loadConfig, loadDotEnvFile } = require('./bridge/config');
const { Bridge } = require('./bridge/bridge');
const { createAutoUnlock } = require('./bridge/autoUnlock');
const { BridgeError } = require('./bridge/errors');

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_PIN_ATTEMPTS = 3;
const MAX_TEXT_LENGTH = 20000;
const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 200;

/** Timing-safe comparison that also handles wrong-length keys safely. */
function timingSafeEqualString(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof BridgeError) {
    sendJson(res, err.status, { ok: false, code: err.code, message: err.message });
  } else {
    sendJson(res, 500, {
      ok: false,
      code: 'INTERNAL',
      message: err && err.message ? err.message : 'internal error',
    });
  }
}

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES && !rejected) {
        rejected = true;
        sendJson(res, 413, {
          ok: false,
          code: 'BAD_REQUEST',
          message: `request body exceeds ${MAX_BODY_BYTES} bytes`,
        });
        req.destroy();
        reject(new Error('body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function parseJsonBody(text) {
  if (!text || !text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new BridgeError('BAD_REQUEST', `invalid JSON body: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeError('BAD_REQUEST', 'body must be a JSON object');
  }
  return parsed;
}

function createServer({ config, bridge }) {
  if (!config) throw new Error('createServer requires a config object');
  if (!bridge) throw new Error('createServer requires a bridge object');
  const startedAt = Date.now();
  let pinFailures = 0;

  function isAuthorized(req) {
    const provided = req.headers['x-api-key'];
    if (typeof provided !== 'string' || !provided) return false;
    return timingSafeEqualString(provided, config.apiKey);
  }

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((err) => {
      if (!res.headersSent) sendError(res, err);
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      let status = { loggedIn: false, e2eeReady: false };
      try {
        status = await bridge.getStatus();
      } catch {
        // Bridge down: report not_ready, still HTTP 200 so monitors can read it.
      }
      const state = status.e2eeReady ? 'ok' : status.loggedIn ? 'degraded' : 'not_ready';
      return sendJson(res, 200, {
        ok: true,
        status: state,
        loggedIn: status.loggedIn,
        e2eeReady: status.e2eeReady,
        uptime: Math.floor((Date.now() - startedAt) / 1000),
      });
    }

    if (!pathname.startsWith('/v1/')) {
      return sendJson(res, 404, { ok: false, code: 'BAD_REQUEST', message: `unknown route: ${req.method} ${pathname}` });
    }
    if (!isAuthorized(req)) {
      return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', message: 'missing or invalid x-api-key header' });
    }

    if (req.method === 'GET' && pathname === '/v1/status') {
      const status = await bridge.getStatus();
      return sendJson(res, 200, { ok: true, ...status });
    }

    if (req.method === 'GET' && pathname === '/v1/debug') {
      const debug = await bridge.debugPage();
      return sendJson(res, 200, { ok: true, ...debug });
    }

    if (req.method === 'GET' && pathname === '/v1/messages') {
      const since = url.searchParams.get('since') || null;
      const rawLimit = url.searchParams.get('limit');
      let limit = DEFAULT_MESSAGE_LIMIT;
      if (rawLimit !== null) {
        limit = Number.parseInt(rawLimit, 10);
        if (!Number.isInteger(limit) || limit < 1) {
          throw new BridgeError('BAD_REQUEST', 'limit must be a positive integer');
        }
        limit = Math.min(limit, MAX_MESSAGE_LIMIT);
      }
      const messages = bridge.getMessages(since, limit);
      return sendJson(res, 200, { ok: true, messages });
    }

    if (req.method === 'POST' && pathname === '/v1/send') {
      const body = parseJsonBody(await readBody(req, res));
      if (typeof body.threadId !== 'string' || !body.threadId.trim()) {
        throw new BridgeError('BAD_REQUEST', 'threadId must be a non-empty string');
      }
      const hasText = typeof body.text === 'string' && body.text.trim().length > 0;
      const hasImage = (typeof body.imageUrl === 'string' && body.imageUrl.trim().length > 0)
        || (typeof body.imagePath === 'string' && body.imagePath.trim().length > 0);
      const hasAudio = (typeof body.audioUrl === 'string' && body.audioUrl.trim().length > 0)
        || (typeof body.audioPath === 'string' && body.audioPath.trim().length > 0);
      if (!hasText && !hasImage && !hasAudio) {
        throw new BridgeError('BAD_REQUEST', 'text must be a non-empty string (or provide imageUrl/imagePath or audioUrl/audioPath)');
      }
      if (hasText && body.text.length > MAX_TEXT_LENGTH) {
        throw new BridgeError('BAD_REQUEST', `text exceeds ${MAX_TEXT_LENGTH} characters`);
      }
      const result = await bridge.send(body.threadId, hasText ? body.text : '', {
        imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : undefined,
        imagePath: typeof body.imagePath === 'string' ? body.imagePath : undefined,
        audioUrl: typeof body.audioUrl === 'string' ? body.audioUrl : undefined,
        audioPath: typeof body.audioPath === 'string' ? body.audioPath : undefined,
        replyToMessageId: typeof body.replyToMessageId === 'string' ? body.replyToMessageId : undefined,
      });
      return sendJson(res, 200, {
        ok: true,
        messageId: result.messageId,
        threadId: result.threadId,
        e2ee: result.e2ee,
      });
    }

    if (req.method === 'POST' && pathname === '/v1/pin') {
      if (pinFailures >= MAX_PIN_ATTEMPTS) {
        return sendJson(res, 429, {
          ok: false,
          code: 'PIN_ATTEMPTS_EXCEEDED',
          message: `PIN attempts exhausted (${MAX_PIN_ATTEMPTS} failed attempts) — restart the bridge to try again. Wrong PINs can lock secure storage.`,
        });
      }
      const body = parseJsonBody(await readBody(req, res));
      if (typeof body.pin !== 'string' || !/^\d{6}$/.test(body.pin)) {
        throw new BridgeError('BAD_REQUEST', 'pin must be a 6-digit string');
      }
      try {
        const result = await bridge.enterPin(body.pin);
        pinFailures = 0;
        return sendJson(res, 200, { ok: true, pinRequired: Boolean(result && result.pinRequired) });
      } catch (err) {
        // Only a submitted-but-rejected PIN counts as an attempt. Browser
        // state errors (BRIDGE_NOT_READY — no dialog open, browser down) mean
        // nothing was submitted to Meta, so they must not burn attempts.
        if (err && err.code === 'PIN_INCORRECT') pinFailures += 1;
        throw err;
      }
    }

    return sendJson(res, 404, { ok: false, code: 'BAD_REQUEST', message: `unknown route: ${req.method} ${pathname}` });
  }

  return server;
}

const BRIDGE_ENV_KEYS = ['BRIDGE_PORT', 'BRIDGE_HOST', 'BRIDGE_API_KEY', 'BRIDGE_PROFILE_DIR', 'BRIDGE_SESSION_FILE', 'BRIDGE_HEADLESS', 'BRIDGE_BASE_URL', 'BRIDGE_PIN', 'BRIDGE_WATCH_THREAD_ID', 'BRIDGE_WATCHDOG_ENABLED', 'BRIDGE_WATCHDOG_INTERVAL_MS', 'BRIDGE_WATCHDOG_MAX_RELOADS'];

/** Keys whose values must never appear in a log line. */
function redactEnvValue(key, value) {
  return key === 'BRIDGE_API_KEY' || key === 'BRIDGE_PIN' ? '<set>' : value;
}

/**
 * Rebuild session.json from the bot's account.txt when the account cookies
 * are newer (or session.json is missing). Returns true when a rebuild was
 * performed. Exported for tests. `opts.accountTxtPath` overrides the
 * account.txt location (tests only); see the call site in main() for the why.
 */
function rebuildSessionIfAccountNewer(config, opts = {}) {
  const accountTxtPath = opts.accountTxtPath || path.resolve(__dirname, '..', 'account.txt');
  const sessionFilePath = path.resolve(__dirname, config.sessionFile);
  let accountStat;
  try {
    accountStat = fs.statSync(accountTxtPath);
  } catch (_) {
    return false; // no account.txt — nothing to rebuild from
  }
  let rebuild = false;
  try {
    const sessionStat = fs.statSync(sessionFilePath);
    rebuild = accountStat.mtimeMs > sessionStat.mtimeMs;
  } catch (_) {
    rebuild = true; // no session file yet — build one
  }
  if (!rebuild) return false;
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'scripts', 'account-to-session.js'), accountTxtPath, sessionFilePath],
    { encoding: 'utf8' },
  );
  if (result.status === 0) {
    console.log('[bridge] session.json rebuilt from account.txt (account cookies are newer)');
    return true;
  }
  console.warn('[bridge] WARNING: could not rebuild session.json from account.txt: ' + String((result.stderr || result.stdout || 'unknown error')).trim() + ' — continuing with the existing session file');
  return false;
}

async function main() {
  // The bridge's own .env is its configuration source of truth: load it
  // with file-wins precedence. The bridge is spawned by the bot launcher
  // under pm2, which reuses the environment captured at `pm2 start` on
  // every `pm2 restart` (pm2 prints "Use --update-env"). A stale BRIDGE_*
  // value inherited that way used to silently defeat the .env file — the
  // bridge logged "no session file found" while session.json existed at
  // the configured path, and editing .env had no effect. Keys the file
  // does NOT set are left alone, so intentional env-var configuration of
  // other keys still works.
  const inherited = {};
  for (const key of BRIDGE_ENV_KEYS) {
    if (process.env[key] !== undefined) inherited[key] = process.env[key];
  }
  loadDotEnvFile(path.join(__dirname, '.env'), process.env, { overwrite: true });
  loadDotEnvFile(path.join(process.cwd(), '.env'), process.env, { overwrite: true });
  for (const key of BRIDGE_ENV_KEYS) {
    if (inherited[key] !== undefined && inherited[key] !== process.env[key]) {
      console.warn(`[bridge] .env overrides inherited ${key} (was "${redactEnvValue(key, inherited[key])}", now "${redactEnvValue(key, process.env[key])}") — if the old value was intentional, remove it from the .env file and set it in the environment instead`);
    }
  }
  const config = loadConfig();
  // AUTO-REBUILD session.json from the bot's account.txt when the account
  // cookies are newer. The bridge logs in as the SAME bot account, so its
  // session.json must track account.txt. Before this, the operator had to
  // rebuild session.json by hand after every cookie change; a stale
  // session.json left the bridge logged-out (sessionDead) while the bot
  // itself worked — the exact failure seen 2026-12-09, where the status
  // said logged-out and nobody rebuilt the session. Now a `pm2 restart
  // goat2` after an account.txt change is enough: the bridge rebuilds its
  // session before the browser starts. It never overwrites a session.json
  // that is newer than account.txt (e.g. a laptop first-login profile),
  // and it never deletes anything — it only (re)writes session.json when
  // account.txt is newer or session.json is missing. A failed rebuild is
  // a warning, not fatal: the bridge proceeds with the existing session.
  rebuildSessionIfAccountNewer(config);
  // Log the effective resolved config (absolute paths) so the next
  // failure is diagnosable from one log line: the operator can see
  // exactly which session file and profile the bridge is using.
  console.log(`[bridge] config: sessionFile=${path.resolve(config.sessionFile)} profileDir=${path.resolve(config.profileDir)} headless=${config.headless} baseUrl=${config.baseUrl} port=${config.port} host=${config.host} watchThreadId=${config.watchThreadId || '(none)'} watchdog=${config.watchdogEnabled ? `on (${config.watchdogIntervalMs}ms, max ${config.watchdogMaxReloads} reloads/10min)` : 'off'}`);
  // The session cookies are .facebook.com-scoped; messenger.com is a
  // different registrable domain and SSO does not carry the session over
  // (proven live 2026-11-21). A non-facebook.com base URL ends the login
  // flow on a login page the cookies can never pass, even when they are
  // valid — warn loudly instead of failing silently after 3 timeouts.
  if (!config.baseUrl.includes('facebook.com')) {
    console.warn(`[bridge] WARNING: BRIDGE_BASE_URL is ${config.baseUrl} — session cookies are .facebook.com-scoped and do not apply on messenger.com, so the bridge will likely never reach a logged-in state. Set BRIDGE_BASE_URL=https://www.facebook.com in .env.`);
  }
  const bridge = new Bridge({ config });
  const server = createServer({ config, bridge });
  await new Promise((resolve) => server.listen(config.port, config.host, resolve));
  console.log(`[bridge] API listening on http://${config.host}:${config.port}`);
  bridge.start().then(
    () => console.log('[bridge] browser ready'),
    (err) => console.error('[bridge] browser failed to start (API still serves /health): ' + err.message),
  );
  // One-shot auto-unlock from BRIDGE_PIN (see bridge/autoUnlock.js). It
  // no-ops until the bridge is logged in and a PIN is required, and never
  // fires twice — the manual /v1/pin endpoint keeps working regardless.
  const autoUnlock = createAutoUnlock({ bridge });
  autoUnlock.start();
  const shutdown = async () => {
    console.log('[bridge] shutting down…');
    autoUnlock.stop();
    server.close();
    await bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[bridge] fatal: ' + err.message);
    process.exit(1);
  });
}

module.exports = {
  createServer,
  timingSafeEqualString,
  rebuildSessionIfAccountNewer,
  MAX_BODY_BYTES,
  MAX_PIN_ATTEMPTS,
  MAX_TEXT_LENGTH,
  DEFAULT_MESSAGE_LIMIT,
  MAX_MESSAGE_LIMIT,
};
