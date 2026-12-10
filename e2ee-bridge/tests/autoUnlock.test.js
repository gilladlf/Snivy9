'use strict';

// Tests for the one-shot automatic secure-storage unlock
// (bridge/autoUnlock.js). All PINs here are obviously fake test data
// ("123456") — never a real PIN.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAutoUnlock, MARKER_FILENAME } = require('../bridge/autoUnlock');
const { BridgeError } = require('../bridge/errors');
const { FakeBridge } = require('./fakes');

const FAKE_PIN = '123456';

function tmpMarker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autounlock-test-'));
  return path.join(dir, MARKER_FILENAME);
}

function captureLogger() {
  const messages = [];
  const logger = {
    info: (m) => messages.push(['info', String(m)]),
    warn: (m) => messages.push(['warn', String(m)]),
    error: (m) => messages.push(['error', String(m)]),
  };
  return { logger, messages };
}

function pinRequiredBridge() {
  const bridge = new FakeBridge();
  bridge.status = { loggedIn: true, e2eeReady: false, pinRequired: true };
  return bridge;
}

function assertPinNeverLogged(messages) {
  for (const [, text] of messages) {
    assert.ok(!text.includes(FAKE_PIN), `PIN value leaked into a log line: ${text}`);
  }
}

test('auto-unlock fires once when logged in + PIN required + PIN configured', async () => {
  const markerPath = tmpMarker();
  const { logger, messages } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  const result = await watcher.checkOnce();
  assert.equal(result.action, 'unlocked');
  assert.equal(bridge.pinCalls.length, 1);
  assert.equal(bridge.pinCalls[0], FAKE_PIN);
  assert.ok(fs.existsSync(markerPath), 'marker file is written after the attempt');
  assert.ok(messages.some(([level, text]) => level === 'info' && text.includes('unlocked automatically')));
  assertPinNeverLogged(messages);
});

test('auto-unlock does not fire without a configured PIN', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: undefined, markerPath, logger });
  const result = await watcher.checkOnce();
  assert.equal(result.action, 'no-pin');
  assert.equal(bridge.pinCalls.length, 0);
  assert.ok(!fs.existsSync(markerPath), 'no marker without an attempt');
});

test('auto-unlock does not fire with a malformed PIN', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  for (const badPin of ['12345', '1234567', 'abcdef', '  ', 'NOT-A-PIN']) {
    const watcher = createAutoUnlock({ bridge, pin: badPin, markerPath, logger });
    const result = await watcher.checkOnce();
    assert.equal(result.action, 'no-pin', `PIN ${JSON.stringify(badPin)} must not trigger`);
  }
  assert.equal(bridge.pinCalls.length, 0);
  assert.ok(!fs.existsSync(markerPath));
});

test('auto-unlock never fires twice (marker blocks the second round)', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  assert.equal((await watcher.checkOnce()).action, 'unlocked');
  assert.equal((await watcher.checkOnce()).action, 'skipped');
  assert.equal(bridge.pinCalls.length, 1);
});

test('a pre-existing marker file blocks auto-unlock from the start', async () => {
  const markerPath = tmpMarker();
  fs.writeFileSync(markerPath, 'attempted before\n');
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  assert.equal((await watcher.checkOnce()).action, 'skipped');
  assert.equal(bridge.pinCalls.length, 0);
});

test('PIN_INCORRECT burns the one shot and logs loudly', async () => {
  const markerPath = tmpMarker();
  const { logger, messages } = captureLogger();
  const bridge = pinRequiredBridge();
  bridge.pinBehavior = async () => {
    throw new BridgeError('PIN_INCORRECT', 'rejected (fake)');
  };
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  const result = await watcher.checkOnce();
  assert.equal(result.action, 'pin-incorrect');
  assert.equal(bridge.pinCalls.length, 1);
  assert.ok(fs.existsSync(markerPath), 'marker is written even on rejection');
  const loud = messages.filter(([level]) => level === 'error').map(([, text]) => text).join('\n');
  assert.ok(loud.includes('AUTO-UNLOCK FAILED'), 'rejection is logged loudly');
  assert.ok(loud.includes('different account'), 'log hints the PIN may belong to another account');
  assert.ok(loud.includes(MARKER_FILENAME), 'log names the marker file to delete');
  assertPinNeverLogged(messages);
  // Second round stays blocked.
  assert.equal((await watcher.checkOnce()).action, 'skipped');
  assert.equal(bridge.pinCalls.length, 1);
});

test('BRIDGE_NOT_READY does not burn the one shot — it retries next round', async () => {
  const markerPath = tmpMarker();
  const { logger, messages } = captureLogger();
  const bridge = pinRequiredBridge();
  bridge.pinBehavior = async () => {
    throw new BridgeError('BRIDGE_NOT_READY', 'no dialog open (fake)');
  };
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  assert.equal((await watcher.checkOnce()).action, 'not-ready');
  assert.equal(bridge.pinCalls.length, 1);
  assert.ok(!fs.existsSync(markerPath), 'no marker when nothing was submitted');
  bridge.pinBehavior = null; // dialog opens; the next round succeeds
  assert.equal((await watcher.checkOnce()).action, 'unlocked');
  assert.equal(bridge.pinCalls.length, 2);
  assert.ok(fs.existsSync(markerPath));
  assertPinNeverLogged(messages);
});

test('auto-unlock does not fire when not logged in or no PIN is required', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const notLoggedIn = new FakeBridge();
  notLoggedIn.status = { loggedIn: false, e2eeReady: false, pinRequired: true };
  const watcher1 = createAutoUnlock({ bridge: notLoggedIn, pin: FAKE_PIN, markerPath, logger });
  assert.equal((await watcher1.checkOnce()).action, 'not-required');
  assert.equal(notLoggedIn.pinCalls.length, 0);

  const noPinNeeded = new FakeBridge();
  noPinNeeded.status = { loggedIn: true, e2eeReady: true, pinRequired: false };
  const watcher2 = createAutoUnlock({ bridge: noPinNeeded, pin: FAKE_PIN, markerPath, logger });
  assert.equal((await watcher2.checkOnce()).action, 'not-required');
  assert.equal(noPinNeeded.pinCalls.length, 0);
  assert.ok(!fs.existsSync(markerPath));
});

test('checkOnce refreshes pin state when the bridge supports it', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  let refreshCalls = 0;
  bridge.refreshPinState = async () => { refreshCalls += 1; };
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, logger });
  await watcher.checkOnce();
  assert.equal(refreshCalls, 1);
});

test('start() warns on a malformed PIN and the timer can be stopped', async () => {
  const markerPath = tmpMarker();
  const { logger, messages } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: '123', markerPath, intervalMs: 50, logger });
  watcher.start();
  watcher.stop();
  assert.ok(
    messages.some(([level, text]) => level === 'warn' && text.includes('not exactly 6 digits')),
    'malformed PIN warns once at start',
  );
  assert.equal(bridge.pinCalls.length, 0);
  assertPinNeverLogged(messages);
});

test('start() polls and unlocks on its own interval', async () => {
  const markerPath = tmpMarker();
  const { logger } = captureLogger();
  const bridge = pinRequiredBridge();
  const watcher = createAutoUnlock({ bridge, pin: FAKE_PIN, markerPath, intervalMs: 10, logger });
  watcher.start();
  try {
    const deadline = Date.now() + 2000;
    while (bridge.pinCalls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(bridge.pinCalls.length, 1, 'the interval round submitted the PIN');
    assert.ok(fs.existsSync(markerPath));
  } finally {
    watcher.stop();
  }
});
