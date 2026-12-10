'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');
const { BridgeError } = require('../bridge/errors');
const { FakeBridge, seedMessages } = require('./fakes');

const KEY = 'test-api-key-0123456789abcdef';
const config = { apiKey: KEY, port: 0, host: '127.0.0.1' };
const AUTH = { 'x-api-key': KEY };

async function withServer(bridge, fn) {
  const server = createServer({ config, bridge });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(base, path, headers = {}) {
  const res = await fetch(base + path, { headers });
  return { status: res.status, body: await res.json() };
}

async function post(base, path, payload, headers = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

test('GET /health is open and reports ok status', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const { status, body } = await get(base, '/health');
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ok');
    assert.equal(body.loggedIn, true);
    assert.equal(body.e2eeReady, true);
    assert.equal(typeof body.uptime, 'number');
  });
});

test('GET /health reports degraded / not_ready states', async () => {
  const degraded = new FakeBridge();
  degraded.status.e2eeReady = false;
  await withServer(degraded, async (base) => {
    const { body } = await get(base, '/health');
    assert.equal(body.status, 'degraded');
  });
  const down = new FakeBridge();
  down.status.loggedIn = false;
  down.status.e2eeReady = false;
  await withServer(down, async (base) => {
    const { body } = await get(base, '/health');
    assert.equal(body.status, 'not_ready');
  });
});

test('GET /v1/status requires auth and returns bridge status', async () => {
  const bridge = new FakeBridge();
  seedMessages(bridge, 3);
  await withServer(bridge, async (base) => {
    const noKey = await get(base, '/v1/status');
    assert.equal(noKey.status, 401);
    assert.equal(noKey.body.code, 'UNAUTHORIZED');
    const wrongKey = await get(base, '/v1/status', { 'x-api-key': 'wrong-key-0123456789' });
    assert.equal(wrongKey.status, 401);
    assert.equal(wrongKey.body.code, 'UNAUTHORIZED');
    const { status, body } = await get(base, '/v1/status', AUTH);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.loggedIn, true);
    assert.equal(body.e2eeReady, true);
    assert.equal(body.pinRequired, false);
    assert.equal(body.threads, 1);
    assert.equal(body.messagesSeen, 3);
  });
});

test('POST /v1/send succeeds with valid auth and body', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const { status, body } = await post(base, '/v1/send', { threadId: 't1', text: 'hi' }, AUTH);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.messageId, 'mid.fake123');
    assert.equal(body.threadId, 't1');
    assert.equal(body.e2ee, true);
    assert.deepEqual(bridge.sendCalls, [{ threadId: 't1', text: 'hi' }]);
  });
});

test('POST /v1/send rejects missing fields and bad JSON', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const noText = await post(base, '/v1/send', { threadId: 't1' }, AUTH);
    assert.equal(noText.status, 400);
    assert.equal(noText.body.code, 'BAD_REQUEST');
    const noThread = await post(base, '/v1/send', { text: 'hi' }, AUTH);
    assert.equal(noThread.status, 400);
    const emptyText = await post(base, '/v1/send', { threadId: 't1', text: '   ' }, AUTH);
    assert.equal(emptyText.status, 400);
    const badJson = await post(base, '/v1/send', '{not json', AUTH);
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 'BAD_REQUEST');
    const noAuth = await post(base, '/v1/send', { threadId: 't1', text: 'hi' });
    assert.equal(noAuth.status, 401);
  });
});

test('POST /v1/send maps each bridge error code to its HTTP status', async () => {
  const cases = [
    ['THREAD_NOT_FOUND', 404],
    ['NOT_E2EE', 422],
    ['SEND_TIMEOUT', 504],
    ['NOT_LOGGED_IN', 503],
    ['BRIDGE_NOT_READY', 503],
  ];
  for (const [code, expectedStatus] of cases) {
    const bridge = new FakeBridge();
    bridge.sendBehavior = () => {
      throw new BridgeError(code, `fake ${code}`);
    };
    await withServer(bridge, async (base) => {
      const { status, body } = await post(base, '/v1/send', { threadId: 't1', text: 'hi' }, AUTH);
      assert.equal(status, expectedStatus, code);
      assert.equal(body.ok, false);
      assert.equal(body.code, code);
    });
  }
});

test('GET /v1/messages supports since cursor and limit', async () => {
  const bridge = new FakeBridge();
  seedMessages(bridge, 5);
  await withServer(bridge, async (base) => {
    const all = await get(base, '/v1/messages', AUTH);
    assert.equal(all.status, 200);
    assert.equal(all.body.messages.length, 5);
    assert.equal(all.body.messages[0].id, 'm1');
    const limited = await get(base, '/v1/messages?limit=2', AUTH);
    assert.equal(limited.body.messages.length, 2);
    const after = await get(base, '/v1/messages?since=m2&limit=2', AUTH);
    assert.deepEqual(after.body.messages.map((m) => m.id), ['m3', 'm4']);
    const badLimit = await get(base, '/v1/messages?limit=abc', AUTH);
    assert.equal(badLimit.status, 400);
    assert.equal(badLimit.body.code, 'BAD_REQUEST');
    const zeroLimit = await get(base, '/v1/messages?limit=0', AUTH);
    assert.equal(zeroLimit.status, 400);
    const noAuth = await get(base, '/v1/messages');
    assert.equal(noAuth.status, 401);
  });
});

test('POST /v1/pin unlocks and validates the PIN format', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const ok = await post(base, '/v1/pin', { pin: '123456' }, AUTH);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.pinRequired, false);
    assert.deepEqual(bridge.pinCalls, ['123456']);
    const short = await post(base, '/v1/pin', { pin: '123' }, AUTH);
    assert.equal(short.status, 400);
    assert.equal(short.body.code, 'BAD_REQUEST');
    const letters = await post(base, '/v1/pin', { pin: 'abcdef' }, AUTH);
    assert.equal(letters.status, 400);
    const noAuth = await post(base, '/v1/pin', { pin: '123456' });
    assert.equal(noAuth.status, 401);
  });
});

test('POST /v1/pin rate-limits after 3 rejected PINs', async () => {
  const bridge = new FakeBridge();
  bridge.pinBehavior = () => {
    throw new BridgeError('PIN_INCORRECT', 'wrong PIN (fake)');
  };
  await withServer(bridge, async (base) => {
    for (let i = 0; i < 3; i += 1) {
      const { status, body } = await post(base, '/v1/pin', { pin: '000000' }, AUTH);
      assert.equal(status, 401, `attempt ${i + 1}`);
      assert.equal(body.code, 'PIN_INCORRECT');
    }
    const locked = await post(base, '/v1/pin', { pin: '000000' }, AUTH);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'PIN_ATTEMPTS_EXCEEDED');
    // Still locked on the next call; the bridge is not consulted again.
    const stillLocked = await post(base, '/v1/pin', { pin: '123456' }, AUTH);
    assert.equal(stillLocked.status, 429);
    assert.equal(bridge.pinCalls.length, 3);
  });
});

test('POST /v1/pin does not count browser-state errors as attempts', async () => {
  // BRIDGE_NOT_READY means nothing was submitted to Meta (no dialog open,
  // browser down) — it must never burn one of the 3 PIN attempts.
  const bridge = new FakeBridge();
  bridge.pinBehavior = () => {
    throw new BridgeError('BRIDGE_NOT_READY', 'no dialog open (fake)');
  };
  await withServer(bridge, async (base) => {
    for (let i = 0; i < 5; i += 1) {
      const { status, body } = await post(base, '/v1/pin', { pin: '123456' }, AUTH);
      assert.equal(status, 503, `attempt ${i + 1}`);
      assert.equal(body.code, 'BRIDGE_NOT_READY');
    }
    // No lockout: a correct PIN afterwards still reaches the bridge.
    bridge.pinBehavior = () => ({ pinRequired: false });
    const ok = await post(base, '/v1/pin', { pin: '123456' }, AUTH);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
  });
});

test('POST /v1/pin resets the failure counter on success', async () => {
  const bridge = new FakeBridge();
  let calls = 0;
  bridge.pinBehavior = () => {
    calls += 1;
    if (calls <= 2) throw new BridgeError('PIN_INCORRECT', 'wrong PIN (fake)');
    return { pinRequired: false };
  };
  await withServer(bridge, async (base) => {
    await post(base, '/v1/pin', { pin: '000000' }, AUTH);
    await post(base, '/v1/pin', { pin: '000000' }, AUTH);
    const ok = await post(base, '/v1/pin', { pin: '123456' }, AUTH);
    assert.equal(ok.status, 200);
    // Counter reset: one more failure is a plain 401, not a lockout.
    bridge.pinBehavior = () => {
      throw new BridgeError('PIN_INCORRECT', 'wrong PIN (fake)');
    };
    const again = await post(base, '/v1/pin', { pin: '000000' }, AUTH);
    assert.equal(again.status, 401);
    assert.equal(again.body.code, 'PIN_INCORRECT');
  });
});

test('unknown routes return 404', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const { status, body } = await get(base, '/nope', AUTH);
    assert.equal(status, 404);
    assert.equal(body.ok, false);
    const v1 = await get(base, '/v1/nope', AUTH);
    assert.equal(v1.status, 404);
  });
});

test('oversized bodies are rejected with 413', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const big = 'x'.repeat(1024 * 1024 + 1);
    const res = await fetch(base + '/v1/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...AUTH },
      body: JSON.stringify({ threadId: 't1', text: big }),
    });
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.ok, false);
  });
});

test('GET /v1/debug requires auth and returns page debug info', async () => {
  const bridge = new FakeBridge();
  await withServer(bridge, async (base) => {
    const noKey = await get(base, '/v1/debug');
    assert.equal(noKey.status, 401);
    assert.equal(noKey.body.code, 'UNAUTHORIZED');
    const { status, body } = await get(base, '/v1/debug', AUTH);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.state, 'running');
    assert.equal(body.url, 'https://www.messenger.com/');
    assert.equal(body.title, 'Messenger');
    assert.equal(body.selectors.threadList, true);
    assert.equal(body.selectors.loginEmail, false);
  });
});
