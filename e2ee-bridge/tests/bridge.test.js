'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Bridge } = require('../bridge/bridge');
const { BridgeError } = require('../bridge/errors');
const { FakePage } = require('./fakes');

function makeFakeDriver(page) {
  return {
    startedWith: undefined,
    stopped: false,
    pinRequired: false,
    loggedIn: true,
    async start(cookies) { this.startedWith = cookies; },
    async stop() { this.stopped = true; },
    async isLoggedIn() { return this.loggedIn; },
    async waitForReady() { return { loggedIn: this.loggedIn, pinRequired: this.pinRequired }; },
    getPage() { return page; },
    async enterPin() { return { pinRequired: false }; },
  };
}

function makeWatcher() {
  const watcher = {
    running: false,
    async start() { watcher.running = true; },
    async stop() { watcher.running = false; },
  };
  return watcher;
}

function writeSessionFile(cookies) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
  const file = path.join(dir, 'session.json');
  fs.writeFileSync(file, JSON.stringify(cookies));
  return file;
}

// Obviously fake cookie values — test data only.
const COOKIES = [
  { name: 'c_user', value: 'fake-user-id-for-tests', domain: '.facebook.com', path: '/' },
  { name: 'xs', value: 'fake-xs-value-for-tests', domain: '.facebook.com', path: '/' },
];

test('Bridge.start loads session cookies and starts the watcher', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const watcher = makeWatcher();
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => watcher, logger: { info: () => {}, warn: () => {} } });
  const status = await bridge.start();
  // loadSessionCookies normalizes sameSite (missing -> 'None') for Playwright.
  assert.deepEqual(driver.startedWith, COOKIES.map((c) => ({ ...c, sameSite: 'None' })));
  assert.equal(watcher.running, true);
  assert.equal(bridge.state, 'running');
  assert.equal(status.loggedIn, true);
  assert.equal(status.e2eeReady, true);
  assert.equal(status.pinRequired, false);
  await bridge.stop();
  assert.equal(watcher.running, false);
  assert.equal(driver.stopped, true);
  assert.equal(bridge.state, 'stopped');
});

test('Bridge.start opens the configured watch thread before starting the watcher', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const watcher = makeWatcher();
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.facebook.com',
    watchThreadId: '123456789012345',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => watcher, logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  const gotos = page.calls.filter((c) => c.type === 'goto');
  assert.equal(gotos.length, 1);
  assert.equal(gotos[0].url, 'https://www.facebook.com/messages/e2ee/t/123456789012345');
  assert.equal(watcher.running, true);
  await bridge.stop();
});

test('Bridge.start does not navigate when no watch thread is configured', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.facebook.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  assert.equal(page.calls.filter((c) => c.type === 'goto').length, 0);
  await bridge.stop();
});

test('Bridge.start proceeds without a session file (profile-only login)', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-')), 'missing.json'),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  assert.equal(driver.startedWith, null);
  assert.equal(bridge.state, 'running');
  await bridge.stop();
});

test('Bridge.start logs the resolved absolute session-file path on success', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const file = writeSessionFile(COOKIES);
  const config = { sessionFile: file, baseUrl: 'https://www.messenger.com' };
  const infos = [];
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: (m) => infos.push(m), warn: () => {} } });
  await bridge.start();
  assert.ok(infos.some((m) => m.includes(`loaded 2 session cookies from ${path.resolve(file)}`)), `expected absolute session path in logs, got: ${infos.join(' | ')}`);
  await bridge.stop();
});

test('Bridge.start logs the absolute path when the session file is missing', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const missing = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-')), 'missing.json');
  const config = { sessionFile: missing, baseUrl: 'https://www.messenger.com' };
  const warns = [];
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: (m) => warns.push(m) } });
  await bridge.start();
  assert.ok(warns.some((m) => m.includes(`no session file found at ${path.resolve(missing)}`)), `expected absolute missing path in warnings, got: ${warns.join(' | ')}`);
  await bridge.stop();
});

test('Bridge.start throws on an invalid session file', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile([{ name: 'c_user', value: 'fake', domain: '.facebook.com', path: '/' }]),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await assert.rejects(bridge.start(), /missing required cookie "xs"/);
});

test('Bridge.start throws NOT_LOGGED_IN when the browser is not logged in', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  driver.loggedIn = false;
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await assert.rejects(
    bridge.start(),
    (err) => err instanceof BridgeError && err.code === 'NOT_LOGGED_IN',
  );
});

test('Bridge.send delegates to the send function with the driver page', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const calls = [];
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({
    config,
    driver,
    createWatcher: () => makeWatcher(),
    sendFn: async (pg, threadId, text, opts) => {
      calls.push({ pg, threadId, text, opts });
      return { messageId: 'mid.x', threadId, e2ee: true };
    },
    logger: { info: () => {}, warn: () => {} },
  });
  await bridge.start();
  const result = await bridge.send('t9', 'hello');
  assert.equal(result.messageId, 'mid.x');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pg, page);
  assert.equal(calls[0].threadId, 't9');
  assert.equal(calls[0].text, 'hello');
  assert.equal(calls[0].opts.baseUrl, 'https://www.messenger.com');
  await bridge.stop();
});

test('Bridge.send guards on state, login, and PIN', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({
    config,
    driver,
    createWatcher: () => makeWatcher(),
    sendFn: async () => ({ messageId: 'mid.x', threadId: 't', e2ee: true }),
    logger: { info: () => {}, warn: () => {} },
  });
  await assert.rejects(
    bridge.send('t', 'hi'),
    (err) => err instanceof BridgeError && err.code === 'BRIDGE_NOT_READY',
  );
  await bridge.start();
  driver.pinRequired = true;
  await assert.rejects(
    bridge.send('t', 'hi'),
    (err) => err instanceof BridgeError && err.code === 'BRIDGE_NOT_READY',
  );
  driver.pinRequired = false;
  driver.loggedIn = false;
  await assert.rejects(
    bridge.send('t', 'hi'),
    (err) => err instanceof BridgeError && err.code === 'NOT_LOGGED_IN',
  );
  await bridge.stop();
});

test('Bridge.getMessages and getStatus read from the store', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  bridge.store.add({ id: 'm1', threadId: 't1', text: 'a', timestamp: 1, isE2EE: true });
  bridge.store.add({ id: 'm2', threadId: 't2', text: 'b', timestamp: 2, isE2EE: true });
  assert.deepEqual(bridge.getMessages(null, 10).map((m) => m.id), ['m1', 'm2']);
  assert.deepEqual(bridge.getMessages('m1', 10).map((m) => m.id), ['m2']);
  const status = await bridge.getStatus();
  assert.equal(status.threads, 2);
  assert.equal(status.messagesSeen, 2);
  await bridge.stop();
});

test('Bridge.enterPin delegates to the driver', async () => {
  const page = new FakePage();
  const driver = makeFakeDriver(page);
  let seenPin = null;
  driver.enterPin = async (pin) => {
    seenPin = pin;
    return { pinRequired: false };
  };
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  const result = await bridge.enterPin('123456');
  assert.equal(seenPin, '123456');
  assert.deepEqual(result, { pinRequired: false });
  await bridge.stop();
});

test('Bridge default watcher attributes messages to the open thread URL', async () => {
  // Regression test for the threadId wiring: the default createWatcher must
  // pass a threadIdProvider derived from the page URL, or every incoming
  // message keeps threadId: null and the bot cannot route it.
  const page = new FakePage();
  await page.goto('https://www.messenger.com/messages/e2ee/t/1234567890123456');
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  // No injected createWatcher — the real default wiring is under test.
  const bridge = new Bridge({ config, driver, logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  assert.equal(typeof page.exposed.__bridgeOnMessage, 'function');
  page.exposed.__bridgeOnMessage({ id: 'mid.1', text: 'hello', timestamp: 1, isE2EE: true });
  const messages = bridge.getMessages(null, 10);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].threadId, '1234567890123456');
  const status = await bridge.getStatus();
  assert.equal(status.threads, 1);
  assert.equal(status.messagesSeen, 1);
  await bridge.stop();
});

test('Bridge default watcher leaves threadId null on a non-thread URL', async () => {
  const page = new FakePage(); // default URL is the messenger.com home page
  const driver = makeFakeDriver(page);
  const config = {
    sessionFile: writeSessionFile(COOKIES),
    baseUrl: 'https://www.messenger.com',
  };
  const bridge = new Bridge({ config, driver, logger: { info: () => {}, warn: () => {} } });
  await bridge.start();
  page.exposed.__bridgeOnMessage({ id: 'mid.2', text: 'hi', timestamp: 1, isE2EE: false });
  assert.equal(bridge.getMessages(null, 10)[0].threadId, null);
  const status = await bridge.getStatus();
  assert.equal(status.threads, 0);
  await bridge.stop();
});

test('Bridge.start retries login after a waitForReady timeout and succeeds', async () => {
  const page = new FakePage();
  let waitCalls = 0;
  let renavigates = 0;
  const driver = {
    pinRequired: false,
    loggedIn: true,
    async start() {},
    async stop() {},
    async isLoggedIn() { return this.loggedIn; },
    async waitForReady() {
      waitCalls++;
      if (waitCalls === 1) throw new BridgeError('BRIDGE_NOT_READY', 'timed out');
      return { loggedIn: true, pinRequired: false };
    },
    async renavigate() { renavigates++; },
    getPage() { return page; },
    async enterPin() { return { pinRequired: false }; },
  };
  const watcher = makeWatcher();
  const config = { sessionFile: writeSessionFile(COOKIES), baseUrl: 'https://www.messenger.com' };
  const warnings = [];
  const bridge = new Bridge({ config, driver, createWatcher: () => watcher, logger: { info: () => {}, warn: (m) => warnings.push(m) } });
  const status = await bridge.start();
  assert.equal(waitCalls, 2);
  assert.equal(renavigates, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /login attempt 1\/3 timed out/);
  assert.equal(bridge.state, 'running');
  assert.equal(status.loggedIn, true);
  await bridge.stop();
});

test('Bridge.start throws after 3 failed login attempts', async () => {
  const page = new FakePage();
  let waitCalls = 0;
  let renavigates = 0;
  const driver = {
    pinRequired: false,
    loggedIn: false,
    async start() {},
    async stop() {},
    async isLoggedIn() { return false; },
    async waitForReady() {
      waitCalls++;
      throw new BridgeError('BRIDGE_NOT_READY', 'timed out');
    },
    async renavigate() { renavigates++; },
    getPage() { return page; },
    async enterPin() { return { pinRequired: false }; },
  };
  const config = { sessionFile: writeSessionFile(COOKIES), baseUrl: 'https://www.messenger.com' };
  const bridge = new Bridge({ config, driver, createWatcher: () => makeWatcher(), logger: { info: () => {}, warn: () => {} } });
  await assert.rejects(bridge.start(), /timed out/);
  assert.equal(waitCalls, 3);
  assert.equal(renavigates, 2);
  assert.equal(bridge.state, 'created');
});
