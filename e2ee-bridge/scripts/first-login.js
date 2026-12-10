#!/usr/bin/env node
'use strict';

/**
 * Headed first login — run on a machine WITH a display (your laptop).
 *
 * The bridge normally logs in headless with session cookies, but Facebook
 * sometimes refuses headless logins (checkpoint, or the cookies are not
 * accepted) and no amount of cookie refreshing fixes it. The reliable
 * recovery is a headed login: a visible browser where YOU log in as the
 * bot account, complete any checkpoint, and enter the secure-storage PIN.
 * The logged-in browser profile IS the E2EE device — copy it to the VPS
 * and the bridge there starts already logged in.
 *
 *   1. Copy this whole e2ee-bridge/ folder to your laptop (USB / SFTP /
 *      any file transfer) and `npm install` + `npx playwright install
 *      chromium` there. Copy your .env and session.json too (same folder).
 *   2. Run:  node scripts/first-login.js
 *   3. A Chromium window opens. Log into Facebook as the BOT account in
 *      that window. Complete any checkpoint Facebook asks for. If a
 *      secure-storage PIN dialog appears, type the PIN there (or set
 *      BRIDGE_PIN in .env first and it will be submitted automatically).
 *   4. Wait — this script watches until the bridge reports e2eeReady,
 *      then prints the exact commands to copy the profile to the VPS.
 *   5. Copy profile/ to the VPS, restart the bot there, and the bridge
 *      starts logged in (no session cookies needed anymore).
 *
 * Nothing here sends data anywhere. The PIN is never logged.
 * Give up with Ctrl+C — the profile keeps whatever login progress you made.
 */

const fs = require('node:fs');
const path = require('node:path');

const BRIDGE_DIR = path.join(__dirname, '..');
const { loadConfig, loadDotEnvFile } = require('../bridge/config');
const { Bridge } = require('../bridge/bridge');
const { createAutoUnlock } = require('../bridge/autoUnlock');

const OVERALL_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_MS = 5000;
const RETRY_DELAY_MS = 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function profileCopyCommands(profileDir) {
  const vpsProfile = '/data/goat2/ariyan-goat2-push/e2ee-bridge/profile';
  return [
    '',
    '=== COPY THE LOGGED-IN PROFILE TO THE VPS ===',
    `Local profile folder: ${profileDir}`,
    `VPS destination:      ${vpsProfile}`,
    '',
    'Option A — Termius SFTP (easiest): upload the whole profile/ folder',
    `  from your laptop to ${vpsProfile} on the VPS (replace the VPS copy).`,
    '',
    'Option B — scp (from a terminal on your laptop):',
    `  scp -r "${profileDir}" root@<VPS-IP-or-host>:${vpsProfile}.new`,
    `  # then on the VPS: rm -rf ${vpsProfile} && mv ${vpsProfile}.new ${vpsProfile}`,
    '',
    'Then on the VPS, restart the bot and check the bridge:',
    '  pm2 restart goat2',
    '  sleep 45; curl -s http://127.0.0.1:8083/health; echo',
    '  # expect: {"ok":true,"status":"ok","loggedIn":true,"e2eeReady":true,...}',
    '',
    'Keep a backup of profile/ — it IS the E2EE device identity. If it is',
    'deleted, the bridge becomes a new device and must be set up again.',
  ].join('\n');
}

async function main() {
  // The bridge's own .env is authoritative here (same file-wins rule as
  // server.js): a stale BRIDGE_* value in the shell must not defeat it.
  loadDotEnvFile(path.join(BRIDGE_DIR, '.env'), process.env, { overwrite: true });
  const config = loadConfig(process.env);
  const headed = { ...config, headless: false };
  const profileDir = path.resolve(headed.profileDir);
  const sessionFile = path.resolve(headed.sessionFile);
  console.log(`[first-login] profile: ${profileDir}`);
  console.log(`[first-login] session file: ${sessionFile} (${fs.existsSync(sessionFile) ? 'found' : 'not found — manual login will be used'})`);
  console.log('[first-login] starting headed Chromium — log into Facebook as the BOT account in the window that opens.');
  console.log('[first-login] Complete any checkpoint. If a secure-storage PIN dialog appears, type the PIN in the browser (or set BRIDGE_PIN in .env first).');
  console.log(`[first-login] Waiting up to ${Math.round(OVERALL_TIMEOUT_MS / 60000)} minutes for e2eeReady (Ctrl+C to stop)…`);

  const bridge = new Bridge({ config: headed });
  const autoUnlock = createAutoUnlock({ bridge });
  autoUnlock.start();
  const deadline = Date.now() + OVERALL_TIMEOUT_MS;
  let started = false;
  while (Date.now() < deadline) {
    if (!started) {
      try {
        await bridge.start();
        started = true;
        console.log('[first-login] bridge started — watching for login + E2EE readiness…');
      } catch (err) {
        // Not logged in yet (user still typing / checkpoint pending).
        // The persistent profile keeps any progress, so retrying is safe.
        console.log(`[first-login] not logged in yet (${err.message}) — retrying, keep logging in in the browser window…`);
        await sleep(RETRY_DELAY_MS);
        continue;
      }
    }
    let status = null;
    try {
      status = await bridge.getStatus();
    } catch {
      status = null;
    }
    if (status && status.e2eeReady) {
      console.log('[first-login] SUCCESS — bridge is logged in and E2EE-ready.');
      try { await bridge.refreshPinState(); } catch { /* best effort */ }
      const finalStatus = await bridge.getStatus().catch(() => status);
      console.log(`[first-login] status: ${JSON.stringify(finalStatus)}`);
      console.log(profileCopyCommands(profileDir));
      autoUnlock.stop();
      await bridge.stop();
      return;
    }
    if (status) {
      console.log(`[first-login] waiting… loggedIn=${status.loggedIn} pinRequired=${status.pinRequired}`);
    }
    await sleep(POLL_MS);
  }
  autoUnlock.stop();
  try { await bridge.stop(); } catch { /* best effort */ }
  console.error('[first-login] TIMED OUT — the bridge never became E2EE-ready.');
  console.error('[first-login] If you are still logged in in the browser window, just copy the profile/ folder to the VPS anyway (see commands above) — the VPS bridge may finish the login there.');
  console.log(profileCopyCommands(profileDir));
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[first-login] fatal: ' + err.message);
    process.exit(1);
  });
}

module.exports = { profileCopyCommands };
