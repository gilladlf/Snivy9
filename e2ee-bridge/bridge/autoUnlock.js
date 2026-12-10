'use strict';

/**
 * One-shot automatic secure-storage unlock from the BRIDGE_PIN env var.
 *
 * When the bridge is logged in and secure storage reports pinRequired, the
 * watcher submits the PIN from `process.env.BRIDGE_PIN` through the SAME
 * internal path the manual POST /v1/pin endpoint uses (`bridge.enterPin`).
 * It fires at most ONCE ever per bridge directory: after an attempt — success
 * or PIN_INCORRECT — a marker file (`.pin-auto-attempted`) is written and
 * the watcher never auto-submits again until a human deletes that file.
 *
 * Safety rules (do not weaken these):
 * - No env PIN, or a PIN that is not exactly 6 digits → nothing happens.
 * - BRIDGE_NOT_READY (no PIN dialog open, browser down) means nothing was
 *   submitted to Meta: no marker is written, no attempt is counted, and the
 *   watcher retries on the next round.
 * - Any other transient error also leaves the marker unwritten (retry later).
 * - PIN_INCORRECT burns the one shot: the marker is written and a loud
 *   warning is logged — the configured PIN is wrong, possibly the wrong
 *   account's PIN. Recovery: fix BRIDGE_PIN in .env, delete the marker file,
 *   restart the bridge.
 * - The PIN value is NEVER logged, never included in any message.
 *
 * The manual POST /v1/pin endpoint and scripts/unlock.js keep working
 * unchanged — they have their own per-process 3-attempt budget.
 */

const fs = require('node:fs');
const path = require('node:path');

const MARKER_FILENAME = '.pin-auto-attempted';
const DEFAULT_INTERVAL_MS = 5000;
const PIN_RE = /^\d{6}$/;

function defaultMarkerPath() {
  return path.join(__dirname, '..', MARKER_FILENAME);
}

function isValidPin(pin) {
  return typeof pin === 'string' && PIN_RE.test(pin.trim());
}

function createAutoUnlock({
  bridge,
  pin = process.env.BRIDGE_PIN,
  markerPath = defaultMarkerPath(),
  intervalMs = DEFAULT_INTERVAL_MS,
  logger = console,
} = {}) {
  if (!bridge) throw new Error('createAutoUnlock requires a bridge object');
  const cleanPin = typeof pin === 'string' ? pin.trim() : pin;
  const pinConfigured = typeof cleanPin === 'string' && cleanPin.length > 0;
  const pinValid = isValidPin(cleanPin);

  let timer = null;
  let checking = false;
  let attempted = false;

  function markerExists() {
    try {
      return fs.existsSync(markerPath);
    } catch {
      return false;
    }
  }

  function writeMarker() {
    try {
      fs.writeFileSync(
        markerPath,
        `Auto-unlock attempted at ${new Date().toISOString()}.\n` +
          'Delete this file to allow one more automatic PIN attempt (after fixing BRIDGE_PIN in .env).\n',
      );
    } catch (err) {
      // Best effort: the in-memory flag still guards this process.
      logger.error(`[bridge] auto-unlock: could not write marker file ${markerPath}: ${err.message}`);
    }
  }

  /**
   * One poll round. Returns an action object (also used by tests):
   *   skipped        already attempted (marker or in-memory flag)
   *   no-pin         no valid 6-digit PIN configured
   *   not-required   not logged in, or no PIN required
   *   not-ready      PIN dialog not open — nothing submitted, retries next round
   *   unlocked       PIN accepted, marker written
   *   pin-incorrect  PIN rejected, marker written, auto-unlock disabled
   *   error          transient failure, no marker, retries next round
   */
  async function checkOnce() {
    if (attempted || markerExists()) return { action: 'skipped' };
    if (!pinValid) return { action: 'no-pin' };
    if (checking) return { action: 'busy' };
    checking = true;
    try {
      // The driver's pinRequired flag is only refreshed on login / PIN entry,
      // so refresh it here — the dialog usually appears after login.
      if (typeof bridge.refreshPinState === 'function') {
        try {
          await bridge.refreshPinState();
        } catch {
          // A failed refresh leaves the last known state; getStatus decides.
        }
      }
      let status;
      try {
        status = await bridge.getStatus();
      } catch {
        return { action: 'error' };
      }
      if (!status || !status.loggedIn || !status.pinRequired) return { action: 'not-required' };
      try {
        await bridge.enterPin(cleanPin);
      } catch (err) {
        if (err && err.code === 'PIN_INCORRECT') {
          attempted = true;
          writeMarker();
          logger.error(
            '[bridge] AUTO-UNLOCK FAILED: the configured BRIDGE_PIN was rejected by Meta — ' +
            'it is wrong, possibly the PIN of a different account. ' +
            'Automatic unlock is now DISABLED until a human fixes BRIDGE_PIN in .env, ' +
            `deletes the marker file (${MARKER_FILENAME}), and restarts the bridge. ` +
            'Manual unlock via POST /v1/pin or scripts/unlock.js still works.',
          );
          return { action: 'pin-incorrect' };
        }
        if (err && err.code === 'BRIDGE_NOT_READY') {
          // Nothing was submitted — do not burn the one shot.
          return { action: 'not-ready' };
        }
        logger.error(`[bridge] auto-unlock error (will retry next round): ${err && err.message ? err.message : err}`);
        return { action: 'error' };
      }
      attempted = true;
      writeMarker();
      logger.info('[bridge] secure storage unlocked automatically (BRIDGE_PIN).');
      return { action: 'unlocked' };
    } finally {
      checking = false;
    }
  }

  function start() {
    if (pinConfigured && !pinValid) {
      logger.warn('[bridge] BRIDGE_PIN is set but is not exactly 6 digits — automatic unlock is disabled (the PIN value is never logged).');
    } else if (pinValid && markerExists()) {
      logger.info(`[bridge] automatic unlock already attempted (marker ${MARKER_FILENAME} exists) — delete it to allow one more attempt.`);
    }
    if (timer) return;
    // One immediate round (no-op until logged in + PIN required), then poll.
    void checkOnce().catch(() => {});
    timer = setInterval(() => {
      void checkOnce().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, checkOnce };
}

module.exports = { createAutoUnlock, MARKER_FILENAME, DEFAULT_INTERVAL_MS };
