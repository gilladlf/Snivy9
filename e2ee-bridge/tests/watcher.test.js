'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { OBSERVER_SCRIPT, parseMessageNode, MessageStore, Watcher } = require('../bridge/watcher');
const { FakePage } = require('./fakes');

test('OBSERVER_SCRIPT is a non-empty string installing a MutationObserver', () => {
  assert.equal(typeof OBSERVER_SCRIPT, 'string');
  assert.ok(OBSERVER_SCRIPT.length > 100);
  assert.ok(OBSERVER_SCRIPT.includes('MutationObserver'));
  assert.ok(OBSERVER_SCRIPT.includes('__bridgeOnMessage'));
  assert.ok(OBSERVER_SCRIPT.includes('__bridgeObserverInstalled'));
});

test('parseMessageNode normalizes a valid node payload', () => {
  const msg = parseMessageNode({
    id: 'mid.1',
    threadId: 't1',
    sender: 'u1',
    senderName: 'Alice',
    text: 'hi',
    timestamp: 1234,
    isE2EE: true,
  });
  assert.deepEqual(msg, {
    id: 'mid.1',
    threadId: 't1',
    sender: 'u1',
    senderName: 'Alice',
    text: 'hi',
    attachments: [],
    timestamp: 1234,
    isE2EE: true,
  });
});

test('parseMessageNode derives sender from the message id when data-sender-id is missing (live Meta DOM)', () => {
  // Verified live 2026-12-09: the bridge reports sender: null for every
  // message (Meta's DOM no longer exposes data-sender-id), but the id
  // embeds the sender as "<senderFbId>@msgr.<unique>".
  const msg = parseMessageNode({
    id: '61596751652149@msgr.7536092090445276996',
    threadId: '3684058965079752',
    sender: null,
    senderName: 'At Tuesday 15:39, Ariyan: hello',
    text: 'Ariyanhello',
    timestamp: 1796801751414,
    isE2EE: true,
  });
  assert.equal(msg.sender, '61596751652149');
  assert.equal(msg.text, 'hello');
});

test('parseMessageNode keeps an explicit sender and cleans command text from the aria-label', () => {
  const msg = parseMessageNode({
    id: '61596751652149@msgr.7536999999999999999',
    threadId: '3684058965079752',
    sender: null,
    senderName: 'At Wednesday 13:46, Ariyan: -ping',
    text: 'Ariyan-ping',
    timestamp: 1796802400000,
    isE2EE: true,
  });
  assert.equal(msg.sender, '61596751652149');
  assert.equal(msg.text, '-ping');
  // A non-message node id (loading banner) has no sender to derive.
  const banner = parseMessageNode({
    id: 'armadillo-loading-indicator-banner',
    threadId: '3684058965079752',
    sender: null,
    senderName: null,
    text: 'Loading...Loading more messages...',
    timestamp: 1796801750754,
    isE2EE: true,
  });
  assert.equal(banner.sender, null);
  assert.equal(banner.text, 'Loading...Loading more messages...');
});

test('parseMessageNode fills defaults and returns null for bad input', () => {
  const msg = parseMessageNode({ id: 'mid.2' });
  assert.equal(msg.threadId, null);
  assert.equal(msg.sender, null);
  assert.equal(msg.text, '');
  assert.equal(msg.isE2EE, false);
  assert.equal(typeof msg.timestamp, 'number');
  assert.equal(parseMessageNode(null), null);
  assert.equal(parseMessageNode('nope'), null);
  assert.equal(parseMessageNode({}), null);
  assert.equal(parseMessageNode({ id: '' }), null);
  assert.equal(parseMessageNode({ id: 42 }), null);
});

test('parseMessageNode normalizes attachments (https only, max 4)', () => {
  const msg = parseMessageNode({
    id: '61596751652149@msgr.1',
    threadId: 't1',
    sender: null,
    senderName: 'At Tuesday 10:45, Ariyan: pic',
    text: 'Ariyanpic',
    attachments: [
      { type: 'photo', url: 'https://scontent.fbcdn.net/v/pic1.jpg' },
      { type: 'photo', url: 'blob:https://www.facebook.com/abc' },
      { type: 'photo', url: 'https://scontent.fbcdn.net/v/pic2.jpg' },
    ],
    timestamp: 1,
    isE2EE: true,
  });
  assert.equal(msg.sender, '61596751652149');
  assert.equal(msg.text, 'pic');
  assert.deepEqual(msg.attachments, [
    { type: 'photo', url: 'https://scontent.fbcdn.net/v/pic1.jpg' },
    { type: 'photo', url: 'https://scontent.fbcdn.net/v/pic2.jpg' },
  ]);
});

test('OBSERVER_SCRIPT parses as valid JavaScript (template-literal escaping)', () => {
  // Regression: a regex written with single backslashes inside the template
  // literal loses them on evaluation (\\/ -> /), breaking the whole script
  // and taking the bridge down (no seen, no dispatch). This test evaluates
  // the RUNTIME string, not just the source.
  assert.doesNotThrow(() => new Function(OBSERVER_SCRIPT));
});

test('OBSERVER_SCRIPT captures image URLs from message nodes', () => {
  assert.ok(OBSERVER_SCRIPT.includes("querySelectorAll('img')"));
  assert.ok(OBSERVER_SCRIPT.includes('attachments'));
});

test('MessageStore dedups by message id', () => {
  const store = new MessageStore();
  const msg = { id: 'm1', threadId: 't1', text: 'a', timestamp: 1, isE2EE: true };
  assert.equal(store.add(msg), true);
  assert.equal(store.add({ ...msg }), false);
  assert.equal(store.size, 1);
});

test('MessageStore evicts oldest messages past its bound', () => {
  const store = new MessageStore(3);
  for (let i = 1; i <= 4; i += 1) {
    store.add({ id: `m${i}`, threadId: 't1', text: `${i}`, timestamp: i, isE2EE: true });
  }
  assert.equal(store.size, 3);
  assert.deepEqual(store.since(null, 10).map((m) => m.id), ['m2', 'm3', 'm4']);
  // Evicted ids can be re-added (they are forgotten).
  assert.equal(store.add({ id: 'm1', threadId: 't1', text: '1', timestamp: 1, isE2EE: true }), true);
});

test('MessageStore.since returns messages after a cursor with a limit', () => {
  const store = new MessageStore();
  for (let i = 1; i <= 5; i += 1) {
    store.add({ id: `m${i}`, threadId: 't1', text: `${i}`, timestamp: i, isE2EE: true });
  }
  assert.deepEqual(store.since(null, 10).map((m) => m.id), ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.deepEqual(store.since('m2', 10).map((m) => m.id), ['m3', 'm4', 'm5']);
  assert.deepEqual(store.since('m2', 2).map((m) => m.id), ['m3', 'm4']);
  assert.deepEqual(store.since('m5', 10), []);
  // Unknown cursor: return from the start.
  assert.deepEqual(store.since('unknown', 2).map((m) => m.id), ['m1', 'm2']);
});

test('MessageStore.threadIds lists distinct threads', () => {
  const store = new MessageStore();
  store.add({ id: 'a', threadId: 't1', text: '', timestamp: 1, isE2EE: true });
  store.add({ id: 'b', threadId: 't2', text: '', timestamp: 2, isE2EE: true });
  store.add({ id: 'c', threadId: 't1', text: '', timestamp: 3, isE2EE: true });
  store.add({ id: 'd', threadId: null, text: '', timestamp: 4, isE2EE: true });
  assert.deepEqual(store.threadIds().sort(), ['t1', 't2']);
});

test('Watcher wires exposeFunction + observer script and stores messages', async () => {
  const page = new FakePage();
  const store = new MessageStore();
  const watcher = new Watcher(page, store);
  await watcher.start();
  assert.equal(watcher.running, true);
  assert.equal(typeof page.exposed.__bridgeOnMessage, 'function');
  assert.ok(page.calls.some((c) => c.type === 'evaluate'), 'observer script should be evaluated');

  page.exposed.__bridgeOnMessage({ id: 'mid.9', threadId: 't7', text: 'hello', timestamp: 42, isE2EE: true });
  assert.equal(store.size, 1);
  assert.equal(store.since(null, 10)[0].text, 'hello');

  // Same id again: deduped.
  page.exposed.__bridgeOnMessage({ id: 'mid.9', threadId: 't7', text: 'hello', timestamp: 42, isE2EE: true });
  assert.equal(store.size, 1);

  // Unparseable payload: ignored, no crash.
  page.exposed.__bridgeOnMessage({ nope: true });
  assert.equal(store.size, 1);

  await watcher.stop();
  assert.equal(watcher.running, false);
});

test('Watcher re-installs the observer after a page navigation', async () => {
  const page = new FakePage();
  const store = new MessageStore();
  const watcher = new Watcher(page, store);
  await watcher.start();
  const evaluatesBefore = page.calls.filter((c) => c.type === 'evaluate').length;
  assert.ok(evaluatesBefore >= 1, 'observer script should be evaluated on start');
  // A send does page.goto, which reloads the document and wipes the injected
  // observer; domcontentloaded must re-install it, or the watcher goes deaf.
  page.emit('domcontentloaded');
  await new Promise((resolve) => setImmediate(resolve));
  const evaluatesAfter = page.calls.filter((c) => c.type === 'evaluate').length;
  assert.ok(evaluatesAfter > evaluatesBefore, 'observer script should be re-evaluated after navigation');
  await watcher.stop();
  assert.equal(watcher.running, false);
});

test('threadIdFromUrl parses E2EE and plain thread URLs', () => {
  const { threadIdFromUrl } = require('../bridge/watcher');
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/e2ee/t/123456789'), '123456789');
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/t/987654321'), '987654321');
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/e2ee/t/123456789/'), '123456789');
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/e2ee/t/123456789?foo=bar'), '123456789');
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/t/123456789#hash'), '123456789');
  assert.equal(threadIdFromUrl('https://www.messenger.com/'), null);
  assert.equal(threadIdFromUrl('https://www.messenger.com/messages/inbox'), null);
  assert.equal(threadIdFromUrl('https://www.messenger.com/login'), null);
  // facebook.com origin (the default): same /messages/t path shape.
  assert.equal(threadIdFromUrl('https://www.facebook.com/messages/e2ee/t/123456789'), '123456789');
  assert.equal(threadIdFromUrl('https://www.facebook.com/messages/t/987654321'), '987654321');
  assert.equal(threadIdFromUrl('https://www.facebook.com/messages'), null);
  assert.equal(threadIdFromUrl(null), null);
  assert.equal(threadIdFromUrl(''), null);
  assert.equal(threadIdFromUrl(42), null);
});

test('Watcher fills a missing threadId from the provider', async () => {
  const page = new FakePage();
  const store = new MessageStore();
  const watcher = new Watcher(page, store, { threadIdProvider: () => 't-from-url' });
  await watcher.start();
  page.exposed.__bridgeOnMessage({ id: 'mid.10', text: 'x', timestamp: 1, isE2EE: true });
  assert.equal(store.since(null, 10)[0].threadId, 't-from-url');
  await watcher.stop();
});

test('Watcher constructor requires a page and a store', () => {
  assert.throws(() => new Watcher(null, new MessageStore()), /requires a page/);
  assert.throws(() => new Watcher(new FakePage(), null), /requires a MessageStore/);
});
