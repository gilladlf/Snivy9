'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildThreadUrl, sendMessage, resolveImagePath } = require('../bridge/sender');
const { SELECTORS } = require('../bridge/selectors');
const { BridgeError } = require('../bridge/errors');
const { FakePage } = require('./fakes');

const BASE = 'https://www.messenger.com';
const FAST = { baseUrl: BASE, timeoutMs: 30, pollMs: 5, maxAttempts: 2 };

function composerVisible(page) {
  page.setVisible(SELECTORS.composer.primary);
  return page;
}

test('buildThreadUrl builds E2EE and plain thread URLs', () => {
  assert.equal(
    buildThreadUrl(BASE, '123', { e2ee: true }),
    'https://www.messenger.com/messages/e2ee/t/123',
  );
  assert.equal(
    buildThreadUrl(BASE, '123', { e2ee: false }),
    'https://www.messenger.com/messages/t/123',
  );
  assert.equal(
    buildThreadUrl(BASE + '/', 'a/b', { e2ee: true }),
    'https://www.messenger.com/messages/e2ee/t/a%2Fb',
  );
  // facebook.com origin (the default): same /messages/t path shape.
  assert.equal(
    buildThreadUrl('https://www.facebook.com', '123', { e2ee: true }),
    'https://www.facebook.com/messages/e2ee/t/123',
  );
  assert.equal(
    buildThreadUrl('https://www.facebook.com', '123', { e2ee: false }),
    'https://www.facebook.com/messages/t/123',
  );
});

test('sendMessage succeeds on the E2EE URL and confirms via the DOM', async () => {
  const page = composerVisible(new FakePage());
  page.evaluateHandler = () => ({ id: 'mid.confirmed' });
  const result = await sendMessage(page, '123', 'hello there', FAST);
  assert.equal(result.messageId, 'mid.confirmed');
  assert.equal(result.threadId, '123');
  assert.equal(result.e2ee, true);
  assert.equal(result.attempts, 1);
  // Navigated to the E2EE URL first.
  assert.equal(page.calls[0].type, 'goto');
  assert.equal(page.calls[0].url, 'https://www.messenger.com/messages/e2ee/t/123');
  // Typed the text and pressed Enter.
  assert.equal(page.filled[SELECTORS.composer.primary], 'hello there');
  assert.ok(page.keyboardCalls.some((c) => c.type === 'press' && c.key === 'Enter'));
});

test('sendMessage uses a local id when the confirmed node has no id', async () => {
  const page = composerVisible(new FakePage());
  page.evaluateHandler = () => ({ id: null });
  const result = await sendMessage(page, '123', 'hi', FAST);
  assert.ok(result.messageId.startsWith('bridge-'));
});

test('sendMessage falls back to keyboard.type when fill fails', async () => {
  const page = composerVisible(new FakePage());
  page.failFillTimes = 1;
  page.evaluateHandler = () => ({ id: 'mid.typed' });
  const result = await sendMessage(page, '123', 'typed text', FAST);
  assert.equal(result.messageId, 'mid.typed');
  assert.ok(page.keyboardCalls.some((c) => c.type === 'type' && c.length === 'typed text'.length));
});

test('sendMessage retries after a failed click and succeeds', async () => {
  const page = composerVisible(new FakePage());
  page.failClickTimes = 1;
  page.evaluateHandler = () => ({ id: 'mid.retry' });
  const result = await sendMessage(page, '123', 'hi', FAST);
  assert.equal(result.messageId, 'mid.retry');
  assert.equal(result.attempts, 2);
});

test('sendMessage throws THREAD_NOT_FOUND when no composer appears anywhere', async () => {
  const page = new FakePage();
  await assert.rejects(
    sendMessage(page, '999', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'THREAD_NOT_FOUND',
  );
  // Both URLs were tried.
  const gotos = page.calls.filter((c) => c.type === 'goto').map((c) => c.url);
  assert.deepEqual(gotos, [
    'https://www.messenger.com/messages/e2ee/t/999',
    'https://www.messenger.com/messages/t/999',
  ]);
});

test('sendMessage throws NOT_E2EE when only the plain URL opens', async () => {
  const page = new FakePage();
  page.gotoHandler = async (url) => {
    // Composer appears only on the plain (non-E2EE) URL.
    page.setVisible(SELECTORS.composer.primary, url.includes('/e2ee/') ? 0 : 1);
    return undefined;
  };
  await assert.rejects(
    sendMessage(page, '123', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'NOT_E2EE',
  );
});

test('sendMessage sends on the plain URL when e2ee is not required', async () => {
  const page = new FakePage();
  page.gotoHandler = async (url) => {
    page.setVisible(SELECTORS.composer.primary, url.includes('/e2ee/') ? 0 : 1);
    return undefined;
  };
  page.evaluateHandler = () => ({ id: 'mid.plain' });
  const result = await sendMessage(page, '123', 'hi', { ...FAST, e2ee: false });
  assert.equal(result.messageId, 'mid.plain');
  assert.equal(result.e2ee, false);
});

test('sendMessage throws NOT_E2EE when the E2EE URL redirects to plain', async () => {
  const page = composerVisible(new FakePage());
  page.gotoHandler = async (url) => {
    if (url.includes('/e2ee/')) return { url: url.replace('/messages/e2ee/t/', '/messages/t/') };
    return undefined;
  };
  await assert.rejects(
    sendMessage(page, '123', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'NOT_E2EE',
  );
});

test('sendMessage throws SEND_TIMEOUT when the message never appears', async () => {
  const page = composerVisible(new FakePage());
  page.evaluateHandler = () => null;
  await assert.rejects(
    sendMessage(page, '123', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'SEND_TIMEOUT',
  );
});

test('sendMessage validates its inputs', async () => {
  const page = composerVisible(new FakePage());
  await assert.rejects(
    sendMessage(page, '', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
  await assert.rejects(
    sendMessage(page, '123', '   ', FAST),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
  await assert.rejects(
    sendMessage(null, '123', 'hi', FAST),
    (err) => err instanceof BridgeError && err.code === 'BRIDGE_NOT_READY',
  );
});

test('resolveImagePath validates a local image file', async () => {
  const tmp = path.join(os.tmpdir(), `sender-test-${Date.now()}.jpg`);
  await fs.promises.writeFile(tmp, Buffer.from([0xff, 0xd8, 0xff]));
  try {
    const resolved = await resolveImagePath({ imagePath: tmp });
    assert.equal(resolved.path, tmp);
    assert.equal(resolved.temp, false);
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
  await assert.rejects(
    resolveImagePath({ imagePath: '/definitely/not/here.jpg' }),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
  await assert.rejects(
    resolveImagePath({ imageUrl: 'ftp://example.com/x.jpg' }),
    (err) => err instanceof BridgeError && err.code === 'BAD_REQUEST',
  );
});

test('sendMessage attaches an image file and sends it with a caption', async () => {
  const tmp = path.join(os.tmpdir(), `sender-img-${Date.now()}.jpg`);
  await fs.promises.writeFile(tmp, Buffer.from([0xff, 0xd8, 0xff]));
  try {
    const page = composerVisible(new FakePage());
    page.setVisible('input[type="file"]', 1);
    // Image count: 0 before the attach, 1 once the file was set.
    let attached = false;
    page.setInputFilesHandler = () => { attached = true; };
    page.evaluateHandler = (fn) => {
      const src = String(fn);
      if (src.includes('querySelectorAll') && src.includes('img')) return attached ? 1 : 0;
      if (src.includes('findSentMessage')) return null;
      return null;
    };
    const result = await sendMessage(page, '123', 'look at this', { ...FAST, imagePath: tmp });
    assert.equal(result.image, true);
    assert.equal(result.threadId, '123');
    assert.equal(result.e2ee, true);
    const setFiles = page.calls.find((c) => c.type === 'setInputFiles');
    assert.ok(setFiles, 'setInputFiles was called');
    assert.equal(setFiles.files, tmp);
    assert.equal(page.filled[SELECTORS.composer.primary], 'look at this');
    assert.ok(page.keyboardCalls.some((c) => c.type === 'press' && c.key === 'Enter'));
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
});

test('sendMessage with an image throws when no file input exists', async () => {
  const tmp = path.join(os.tmpdir(), `sender-img-${Date.now()}.jpg`);
  await fs.promises.writeFile(tmp, Buffer.from([0xff, 0xd8, 0xff]));
  try {
    const page = composerVisible(new FakePage());
    // No file input visible, no attach button: attach must fail.
    page.evaluateHandler = () => 0;
    await assert.rejects(
      sendMessage(page, '123', 'pic', { ...FAST, imagePath: tmp }),
      (err) => err instanceof BridgeError && err.code === 'SEND_TIMEOUT',
    );
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
});
