'use strict';

/**
 * Incoming-message watching.
 *
 * The browser page reports new message nodes via a MutationObserver injected
 * with page.evaluate (OBSERVER_SCRIPT, exported as a string so tests can
 * inspect it and the fake page can record it). Observed nodes are handed to
 * Node through page.exposeFunction('__bridgeOnMessage'), parsed by the pure
 * parseMessageNode(), and stored in a deduping, bounded MessageStore.
 *
 * KNOWN LIMIT: the observer can only report messages whose DOM node carries
 * an id (data-message-id / id attribute). If Meta's DOM stops exposing
 * message ids, the watcher sees nothing — re-verify live (see
 * docs/RESEARCH.md §3: selectors are FRAGILE).
 *
 * NAVIGATION: a page navigation reloads the document and wipes the injected
 * observer script (page.evaluate code does not survive navigation, while
 * exposeFunction bindings do). Every bridge send does page.goto, so without
 * re-installing after each navigation the watcher would go deaf after the
 * first send and the bot would answer once, then never again. Watcher.start
 * therefore subscribes to the page's domcontentloaded event and re-installs
 * the observer after every navigation; the MessageStore dedupes by id, so
 * re-scanning the thread on re-install cannot double-deliver.
 */

const OBSERVER_SCRIPT = `
(function () {
  if (window.__bridgeObserverInstalled) return;
  window.__bridgeObserverInstalled = true;

  // Best-effort extraction from a DOM node that looks like a message.
  // Messenger's DOM is obfuscated and changes often; this reads stable-ish
  // attributes (data-*, aria-label, id) and falls back to text content.
  function extract(node) {
    if (!node || node.nodeType !== 1) return null;
    var host = node.closest ? node.closest('[data-testid="message"], [data-message-id]') : null;
    var el = host || node;
    var id = el.getAttribute('data-message-id') || el.getAttribute('id') || null;
    var text = (el.textContent || '').trim();
    if (!id && !text) return null;
    // Pictures: collect image URLs inside the message node so the bot can
    // receive photos (the poller passes them as event attachments). Only
    // http(s) URLs — blob:/data: URLs are browser-local and the bot (Node)
    // cannot download them. E2EE images served from the CDN come through
    // as https URLs; blob:-only images arrive without a usable URL.
    var attachments = [];
    if (el.querySelectorAll) {
      var imgs = el.querySelectorAll('img');
      for (var i = 0; i < imgs.length && attachments.length < 4; i++) {
        var src = imgs[i].getAttribute('src');
        if (src && /^https?:\\/\\//.test(src)) attachments.push({ type: 'photo', url: src });
      }
    }
    return {
      id: id,
      threadId: null, // filled in by the bridge from the current page URL
      sender: el.getAttribute('data-sender-id') || null,
      senderName: el.getAttribute('aria-label') || el.getAttribute('data-sender-name') || null,
      text: text,
      timestamp: Date.now(),
      isE2EE: window.location.pathname.indexOf('/e2ee/') !== -1,
      attachments: attachments,
    };
  }

  function report(node) {
    var data = extract(node);
    if (data && data.id && window.__bridgeOnMessage) window.__bridgeOnMessage(data);
  }

  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    var nodes = root.querySelectorAll('[data-testid="message"], [data-message-id]');
    nodes.forEach(report);
  }

  window.__bridgeObserver = new MutationObserver(function (mutations) {
    mutations.forEach(function (mutation) {
      mutation.addedNodes.forEach(function (node) {
        report(node);
        scan(node);
      });
    });
  });
  window.__bridgeObserver.observe(document.body, { childList: true, subtree: true });
  scan(document.body);
})();
`;

/**
 * Pure: extract a thread id from a messenger.com thread URL, or null.
 * Handles /messages/e2ee/t/<id> and /messages/t/<id>, with optional
 * trailing slash, query string, or hash. Never throws on bad input.
 */
function threadIdFromUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  const m = url.match(/\/messages\/(?:e2ee\/)?t\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Pure: normalize one observed node payload into a message object, or null
 * when the payload is unusable (no id). Never throws on bad input.
 */
function parseMessageNode(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (typeof data.id !== 'string' || !data.id) return null;
  // Sender: Meta's DOM no longer exposes data-sender-id on message nodes,
  // so the observer reports sender: null — and the bot's poller silently
  // skips every message without a sender id (bot "sees" but never replies).
  // But the message id itself embeds the sender: "<senderFbId>@msgr.<unique>"
  // (verified live 2026-12-09 — every real message in the watched thread
  // follows it, e.g. "61596751652149@msgr.7536092090445276996"). Derive it.
  let sender = typeof data.sender === 'string' && data.sender ? data.sender : null;
  if (!sender) {
    const idMatch = data.id.match(/^(\d+)@msgr\./);
    if (idMatch) sender = idMatch[1];
  }
  const senderName = typeof data.senderName === 'string' ? data.senderName : null;
  // Text: the observed node's textContent often includes the sender's name
  // ("Ariyan-ping" for a "-ping" message) because the name element sits
  // inside the message node — commands then never match their prefix. The
  // aria-label carries the authoritative form "At <Day> <Time>, <Name>:
  // <message>"; use the message part when it parses, else keep the DOM text.
  let text = typeof data.text === 'string' ? data.text : '';
  if (senderName) {
    const ariaMatch = senderName.match(/^At\s+[^,]+,\s*([^:]+):\s*([\s\S]*)$/);
    if (ariaMatch) text = ariaMatch[2];
  }
  let attachments = [];
  if (Array.isArray(data.attachments)) {
    for (const a of data.attachments) {
      if (a && typeof a.url === 'string' && /^https?:\/\//.test(a.url) && attachments.length < 4)
        attachments.push({ type: 'photo', url: a.url });
    }
  }
  return {
    id: data.id,
    threadId: typeof data.threadId === 'string' && data.threadId ? data.threadId : null,
    sender,
    senderName,
    text,
    attachments,
    timestamp: typeof data.timestamp === 'number' && Number.isFinite(data.timestamp)
      ? data.timestamp
      : Date.now(),
    isE2EE: data.isE2EE === true,
  };
}

/** Bounded, deduping in-memory message store with cursor-based reads. */
class MessageStore {
  constructor(maxSize = 1000) {
    this.maxSize = maxSize;
    this.messages = [];
    this.ids = new Set();
  }

  /** Add a message; returns false when it was already seen (dedup). */
  add(message) {
    if (!message || typeof message.id !== 'string' || !message.id) return false;
    if (this.ids.has(message.id)) return false;
    this.messages.push(message);
    this.ids.add(message.id);
    while (this.messages.length > this.maxSize) {
      const evicted = this.messages.shift();
      this.ids.delete(evicted.id);
    }
    return true;
  }

  /**
   * Messages after the `since` cursor (a message id). An unknown or missing
   * cursor returns from the start. Limited to `limit` messages.
   *
   * A cursor that is NOT in the store (evicted by the 1000-message cap, or
   * from before a restart) must NOT rewind to the start — that re-delivers
   * the whole history and the bot answers every old message again
   * (duplicate replies). Return nothing instead; the poller only ever
   * wants messages after a cursor it has actually seen.
   */
  since(cursor, limit = 50) {
    if (!cursor) return this.messages.slice(0, limit);
    const idx = this.messages.findIndex((m) => m.id === cursor);
    if (idx === -1) return [];
    return this.messages.slice(idx + 1, idx + 1 + limit);
  }

  threadIds() {
    return [...new Set(this.messages.map((m) => m.threadId).filter(Boolean))];
  }

  get size() {
    return this.messages.length;
  }
}

/** Wires a Playwright page's MutationObserver reports into a MessageStore. */
class Watcher {
  constructor(page, store, { threadIdProvider } = {}) {
    if (!page) throw new Error('Watcher requires a page');
    if (!store) throw new Error('Watcher requires a MessageStore');
    this.page = page;
    this.store = store;
    this.threadIdProvider = threadIdProvider || null;
    this.running = false;
  }

  async start() {
    await this.page.exposeFunction('__bridgeOnMessage', (data) => this.handle(data));
    await this.installObserver();
    // Re-install after every navigation (see header note): page.goto in a
    // send reloads the document and wipes the injected observer.
    if (typeof this.page.on === 'function') {
      this._navHandler = () => {
        this.installObserver().catch(() => { /* best effort; the next navigation retries */ });
      };
      this.page.on('domcontentloaded', this._navHandler);
    }
    this.running = true;
  }

  /** (Re-)install the MutationObserver script on the current document. */
  async installObserver() {
    await this.page.evaluate(OBSERVER_SCRIPT);
  }

  handle(data) {
    const message = parseMessageNode(data);
    if (!message) return;
    if (!message.threadId && this.threadIdProvider) {
      try {
        const threadId = this.threadIdProvider();
        if (typeof threadId === 'string' && threadId) message.threadId = threadId;
      } catch {
        // Provider failure must never drop the message.
      }
    }
    this.store.add(message);
  }

  async stop() {
    if (this._navHandler && typeof this.page.off === 'function') {
      try { this.page.off('domcontentloaded', this._navHandler); } catch { /* ignore */ }
    }
    try {
      await this.page.evaluate(
        'if (window.__bridgeObserver) { window.__bridgeObserver.disconnect(); window.__bridgeObserver = null; }'
        + ' window.__bridgeObserverInstalled = false;',
      );
    } catch {
      // Page may already be gone.
    }
    this.running = false;
  }
}

module.exports = { OBSERVER_SCRIPT, parseMessageNode, threadIdFromUrl, MessageStore, Watcher };
