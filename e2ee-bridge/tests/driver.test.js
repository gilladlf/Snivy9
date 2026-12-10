'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDriver, MAX_RESTARTS } = require('../bridge/driver');
const { SELECTORS } = require('../bridge/selectors');
const { BridgeError } = require('../bridge/errors');
const { FakeChromium, FakePage } = require('./fakes');

function testConfig() {
  return { profileDir: '/tmp/fake-profile', headless: true, baseUrl: 'https://www.messenger.com' };
}

// Obviously fake cookie values — test data only.
const COOKIES = [
  { name: 'c_user', value: 'fake-user-id-for-tests', domain: '.facebook.com', path: '/' },
  { name: 'xs', value: 'fake-xs-value-for-tests', domain: '.facebook.com', path: '/' },
];

async function waitFor(fn, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (fn()) return;
    if (Date.now() >= deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('driver start launches a persistent context with cookies and navigates', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start(COOKIES);
  assert.equal(driver.state, 'running');
  assert.equal(chromium.launchCalls.length, 1);
  assert.equal(chromium.launchCalls[0].userDataDir, '/tmp/fake-profile');
  assert.equal(chromium.launchCalls[0].options.headless, true);
  assert.ok(chromium.launchCalls[0].options.args.includes('--no-sandbox'));
  assert.ok(chromium.launchCalls[0].options.args.includes('--disable-dev-shm-usage'));
  assert.deepEqual(chromium.contexts[0].cookies, COOKIES);
  const page = driver.getPage();
  assert.ok(page);
  // facebook.com first (session cookies are .facebook.com-scoped), then messenger.com.
  assert.equal(page.calls[0].type, 'goto');
  assert.equal(page.calls[0].url, 'https://www.facebook.com');
  assert.equal(page.calls[1].type, 'goto');
  assert.equal(page.calls[1].url, 'https://www.messenger.com');
  await driver.stop();
  assert.equal(driver.state, 'stopped');
  assert.equal(chromium.contexts[0].closed, true);
});

test('driver start with a facebook.com origin lands on facebook.com/messages', async () => {
  const chromium = new FakeChromium();
  const config = { profileDir: '/tmp/fake-profile', headless: true, baseUrl: 'https://www.facebook.com' };
  const driver = createDriver({ chromium, config, logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start(COOKIES);
  assert.equal(driver.state, 'running');
  const page = driver.getPage();
  const gotos = page.calls.filter((c) => c.type === 'goto');
  assert.equal(gotos.length, 2);
  assert.equal(gotos[0].url, 'https://www.facebook.com');
  assert.equal(gotos[1].url, 'https://www.facebook.com/messages');
  await driver.stop();
});

test('driver start warns when facebook.com still shows the login form (stale cookies)', async () => {
  const chromium = new FakeChromium();
  const page = new FakePage();
  page.setVisible('input#email', 1);
  chromium.nextPage = page;
  const warnings = [];
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} } });
  await driver.start(COOKIES);
  assert.equal(driver.state, 'running');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /facebook\.com still shows the login form/);
  assert.match(warnings[0], /stale\/invalid/);
  await driver.stop();
});

test('driver start warns differently when no session cookies were loaded at all', async () => {
  // Regression test: the login-form warning used to claim "after adding
  // session cookies" unconditionally, even when NO cookies were loaded
  // (no session file). That sent the operator down the "refresh the
  // cookies" path while the real fault was that the session file was
  // never read. With no cookies, the warning must say so and must NOT
  // blame stale cookies.
  const chromium = new FakeChromium();
  const page = new FakePage();
  page.setVisible('input#email', 1);
  chromium.nextPage = page;
  const warnings = [];
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} } });
  await driver.start(null);
  assert.equal(driver.state, 'running');
  assert.ok(warnings.some((m) => /no session cookies to add/.test(m)), `expected no-cookies notice, got: ${warnings.join(' | ')}`);
  assert.ok(warnings.some((m) => /NO session cookies were loaded/.test(m)), `expected no-cookies warning, got: ${warnings.join(' | ')}`);
  assert.ok(!warnings.some((m) => /stale\/invalid/.test(m)), 'must not blame stale cookies when none were loaded');
  await driver.stop();
});

test('driver renavigate repeats the facebook-then-messenger navigation', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start(COOKIES);
  const page = driver.getPage();
  assert.equal(page.calls.filter((c) => c.type === 'goto').length, 2);
  await driver.renavigate();
  const gotos = page.calls.filter((c) => c.type === 'goto');
  assert.equal(gotos.length, 4);
  assert.equal(gotos[2].url, 'https://www.facebook.com');
  assert.equal(gotos[3].url, 'https://www.messenger.com');
  await driver.stop();
});

test('driver debugPage reports the facebook login-form check', async () => {
  const chromium = new FakeChromium();
  const page = new FakePage();
  page.setVisible('input#email', 1);
  chromium.nextPage = page;
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start(COOKIES);
  const debug = await driver.debugPage();
  assert.equal(debug.facebookLoginForm, true);
  await driver.stop();
});

test('driver start without an injected launcher fails clearly when playwright is missing', async () => {
  const driver = createDriver({ config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await assert.rejects(driver.start(), /playwright is not installed/);
});

test('isLoggedIn distinguishes login page, Messenger UI, and unknown state', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();

  assert.equal(await driver.isLoggedIn(), false); // nothing visible yet

  page.setVisible(SELECTORS.loginEmail.primary);
  assert.equal(await driver.isLoggedIn(), false);

  page.setVisible(SELECTORS.loginEmail.primary, 0);
  page.setVisible(SELECTORS.threadList.primary);
  assert.equal(await driver.isLoggedIn(), true);

  page.setVisible(SELECTORS.threadList.primary, 0);
  page.setVisible(SELECTORS.loggedInIndicator.primary);
  assert.equal(await driver.isLoggedIn(), true);

  await driver.stop();
});

test('waitForReady returns login + PIN state', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  driver.getPage().setVisible(SELECTORS.threadList.primary);
  const ready = await driver.waitForReady({ timeoutMs: 500, intervalMs: 10 });
  assert.deepEqual(ready, { loggedIn: true, pinRequired: false });
  await driver.stop();
});

test('waitForReady times out with BRIDGE_NOT_READY when never logged in', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  await assert.rejects(
    driver.waitForReady({ timeoutMs: 30, intervalMs: 5 }),
    (err) => err instanceof BridgeError && err.code === 'BRIDGE_NOT_READY',
  );
  await driver.stop();
});

test('PIN prompt detection requires both dialog and input', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();

  assert.equal(driver.pinRequired, false);

  // Dialog alone is not enough.
  page.setVisible(SELECTORS.pinDialog.primary);
  assert.equal(await driver.refreshPinState(), false);

  // Dialog + input = PIN required.
  page.setVisible(SELECTORS.pinInput.primary);
  assert.equal(await driver.refreshPinState(), true);
  assert.equal(driver.pinRequired, true);

  // Input alone (e.g. login page password field) is not enough.
  page.setVisible(SELECTORS.pinDialog.primary, 0);
  assert.equal(await driver.refreshPinState(), false);

  await driver.stop();
});

test('enterPin types the PIN into the prompt and submits', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  page.setVisible(SELECTORS.pinDialog.primary);
  page.setVisible(SELECTORS.pinInput.primary);
  page.setVisible(SELECTORS.pinSubmit.primary);
  // Simulate the dialog closing after a correct PIN is submitted: hide the
  // dialog + input when the PIN is filled (pinRequired needs both visible),
  // but leave the submit button visible so the submit click still happens.
  page.fillHandler = async () => {
    page.setVisible(SELECTORS.pinDialog.primary, 0);
    page.setVisible(SELECTORS.pinInput.primary, 0);
  };
  const result = await driver.enterPin('123456', { settleMs: 0 });
  assert.equal(page.filled[SELECTORS.pinInput.primary], '123456');
  assert.ok(page.calls.some((c) => c.type === 'click' && c.selector === SELECTORS.pinSubmit.primary));
  assert.equal(result.pinRequired, false);
  await driver.stop();
});

test('enterPin throws PIN_INCORRECT when the dialog stays open after submit', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  page.setVisible(SELECTORS.pinDialog.primary);
  page.setVisible(SELECTORS.pinInput.primary);
  page.setVisible(SELECTORS.pinSubmit.primary);
  // No fillHandler: the fake page keeps showing the dialog, i.e. the PIN
  // was rejected.
  await assert.rejects(
    driver.enterPin('000000', { settleMs: 0 }),
    (err) => err instanceof BridgeError && err.code === 'PIN_INCORRECT',
  );
  await driver.stop();
});

test('enterPin rejects a malformed PIN and a missing prompt', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  await assert.rejects(
    driver.enterPin('123', { settleMs: 0 }),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
  await assert.rejects(
    driver.enterPin('abcdef', { settleMs: 0 }),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
  // Well-formed PIN but no prompt visible.
  await assert.rejects(
    driver.enterPin('123456', { settleMs: 0 }),
    (err) => err instanceof BridgeError && err.code === 'BRIDGE_NOT_READY',
  );
  await driver.stop();
});

test('driver restarts the browser on crash, then gives up after MAX_RESTARTS', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start(COOKIES);
  assert.equal(chromium.launchCalls.length, 1);

  for (let i = 1; i <= MAX_RESTARTS; i += 1) {
    driver.getPage().emit('crash');
    await waitFor(() => chromium.launchCalls.length === 1 + i);
    assert.equal(driver.state, 'running');
    assert.equal(driver.restartCount, i);
  }

  // One more crash past the limit: no relaunch, state failed.
  driver.getPage().emit('crash');
  await waitFor(() => driver.state === 'failed');
  assert.equal(chromium.launchCalls.length, 1 + MAX_RESTARTS);
  assert.equal(driver.restartCount, MAX_RESTARTS + 1);
  await driver.stop();
});

test('driver does not restart on crash while stopping', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  await driver.stop();
  page.emit('crash');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(chromium.launchCalls.length, 1);
  assert.equal(driver.state, 'stopped');
});

test('debugPage reports the open-thread probe', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  const probe = { observerInstalled: true, messageNodes: 4, messageNodesWithId: 3, sampleTexts: ['hello', 'hi'], hasComposer: true, dialogText: null, bodyText: 'hello hi' };
  page.evaluateHandler = () => probe;

  const debug = await driver.debugPage();
  assert.deepEqual(debug.thread, probe);

  await driver.stop();
  const dead = await driver.debugPage();
  assert.equal(dead.thread, null);
});

test('debugPage reports captured console and network errors', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  page.emit('console', { type: () => 'error', text: () => 'boom in chat app' });
  page.emit('console', { type: () => 'log', text: () => 'not an error' });
  page.emit('pageerror', new Error('chat blew up'));
  page.emit('requestfailed', { url: () => 'https://www.facebook.com/api/graphql/', failure: () => ({ errorText: 'net::ERR_BLOCKED_BY_CLIENT' }) });
  page.emit('response', { url: () => 'https://www.facebook.com/api/graphql/', status: () => 403 });
  page.emit('response', { url: () => 'https://www.facebook.com/ok', status: () => 200 });

  const debug = await driver.debugPage();
  assert.equal(debug.errors.length, 4);
  assert.equal(debug.errors[0].kind, 'console');
  assert.equal(debug.errors[0].text, 'boom in chat app');
  assert.equal(debug.errors[1].kind, 'pageerror');
  assert.equal(debug.errors[2].kind, 'requestfailed');
  assert.equal(debug.errors[2].url, 'https://www.facebook.com/api/graphql/');
  assert.equal(debug.errors[3].kind, 'http');
  assert.equal(debug.errors[3].status, 403);

  await driver.stop();
});

test('debugPage reports url, title, and selector visibility for a login page', async () => {
  const chromium = new FakeChromium();
  const driver = createDriver({ chromium, config: testConfig(), logger: { info: () => {}, warn: () => {}, error: () => {} } });
  await driver.start();
  const page = driver.getPage();
  page._title = 'Log in to Facebook';
  page.setVisible(SELECTORS.loginEmail.primary);

  const debug = await driver.debugPage();
  assert.equal(debug.state, 'running');
  assert.equal(debug.url, 'https://www.messenger.com');
  assert.equal(debug.title, 'Log in to Facebook');
  assert.equal(debug.selectors.loginEmail, true);
  assert.equal(debug.selectors.threadList, false);
  assert.equal(debug.selectors.loggedInIndicator, false);

  await driver.stop();
  const dead = await driver.debugPage();
  assert.equal(dead.url, null);
  assert.equal(dead.title, null);
  assert.deepEqual(dead.selectors, {});
});
