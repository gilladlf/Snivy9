'use strict';

/**
 * Fake Playwright objects for the mocked test suite. No real browser, no
 * network, no Playwright install needed.
 *
 * FakePage models a DOM as a map of selector → visible count, plus scripted
 * hooks (gotoHandler, evaluateHandler) for per-test behaviour. All values
 * used here are obviously fake test data.
 */

const { MessageStore } = require('../bridge/watcher');

class FakeLocator {
  constructor(page, selector) {
    this.page = page;
    this.selector = selector;
  }

  async count() {
    return this.page._count(this.selector);
  }

  async isVisible() {
    return (await this.count()) > 0;
  }

  async click() {
    if (this.page.failClickTimes > 0) {
      this.page.failClickTimes -= 1;
      throw new Error('click failed (fake)');
    }
    this.page.calls.push({ type: 'click', selector: this.selector });
  }

  async fill(value) {
    if (this.page.failFillTimes > 0) {
      this.page.failFillTimes -= 1;
      throw new Error('fill failed (fake)');
    }
    this.page.calls.push({ type: 'fill', selector: this.selector });
    this.page.filled[this.selector] = value;
    // Optional per-test hook (e.g. simulate a dialog closing after fill).
    if (this.page.fillHandler) await this.page.fillHandler(this.selector, value);
  }

  async type(value) {
    this.page.calls.push({ type: 'type', selector: this.selector, length: value.length });
  }

  async textContent() {
    return this.page._text(this.selector);
  }

  async setInputFiles(files) {
    this.page.calls.push({ type: 'setInputFiles', selector: this.selector, files });
    if (this.page.setInputFilesHandler) await this.page.setInputFilesHandler(this.selector, files);
  }

  async waitFor() {
    if ((await this.count()) === 0) throw new Error(`Timeout waiting for ${this.selector}`);
  }

  first() {
    return this;
  }

  locator(selector) {
    return new FakeLocator(this.page, `${this.selector} ${selector}`);
  }
}

class FakePage {
  constructor() {
    this.calls = [];
    this.filled = {};
    this.visible = new Map();
    this.texts = new Map();
    this._url = 'https://www.messenger.com/';
    this._title = 'Messenger';
    this.exposed = {};
    this.listeners = {};
    this.evaluateHandler = null;
    this.gotoHandler = null;
    this.fillHandler = null;
    this.failClickTimes = 0;
    this.failFillTimes = 0;
    this.keyboardCalls = [];
    this.keyboard = {
      type: async (text) => {
        this.keyboardCalls.push({ type: 'type', length: text.length });
      },
      press: async (key) => {
        this.keyboardCalls.push({ type: 'press', key });
      },
    };
  }

  setVisible(selector, count = 1) {
    this.visible.set(selector, count);
    return this;
  }

  setText(selector, text) {
    this.texts.set(selector, text);
    return this;
  }

  _count(selector) {
    return this.visible.get(selector) ?? 0;
  }

  _text(selector) {
    return this.texts.get(selector) ?? null;
  }

  locator(selector) {
    return new FakeLocator(this, selector);
  }

  async goto(url, _opts) {
    this.calls.push({ type: 'goto', url });
    if (this.gotoHandler) {
      const result = await this.gotoHandler(url);
      this._url = (result && result.url) || url;
    } else {
      this._url = url;
    }
  }

  url() {
    return this._url;
  }

  async title() {
    return this._title;
  }

  async waitForSelector(selector, _opts) {
    if (this._count(selector) > 0) return this.locator(selector);
    throw new Error(`Timeout waiting for selector ${selector}`);
  }

  async evaluate(fn, arg) {
    this.calls.push({ type: 'evaluate', fnType: typeof fn });
    if (this.evaluateHandler) return this.evaluateHandler(fn, arg);
    return null;
  }

  async exposeFunction(name, fn) {
    this.exposed[name] = fn;
  }

  on(event, fn) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
  }

  emit(event, ...args) {
    for (const fn of this.listeners[event] || []) fn(...args);
  }

  async close() {
    this.calls.push({ type: 'close' });
  }
}

class FakeContext {
  constructor(page) {
    this._page = page || new FakePage();
    this.cookies = [];
    this.closed = false;
  }

  pages() {
    return [this._page];
  }

  async newPage() {
    return this._page;
  }

  async addCookies(cookies) {
    this.cookies.push(...cookies);
  }

  async close() {
    this.closed = true;
  }
}

class FakeChromium {
  constructor() {
    this.contexts = [];
    this.launchCalls = [];
    this.nextPage = null;
  }

  async launchPersistentContext(userDataDir, options) {
    this.launchCalls.push({ userDataDir, options });
    const context = new FakeContext(this.nextPage || undefined);
    this.nextPage = null;
    this.contexts.push(context);
    return context;
  }
}

/** Fake Bridge for HTTP server tests (uses the real MessageStore). */
class FakeBridge {
  constructor() {
    this.status = { loggedIn: true, e2eeReady: true, pinRequired: false };
    this.store = new MessageStore();
    this.sendBehavior = null;
    this.pinBehavior = null;
    this.sendCalls = [];
    this.pinCalls = [];
  }

  async getStatus() {
    return {
      ...this.status,
      threads: this.store.threadIds().length,
      messagesSeen: this.store.size,
    };
  }

  async send(threadId, text) {
    this.sendCalls.push({ threadId, text });
    if (this.sendBehavior) return this.sendBehavior(threadId, text);
    return { messageId: 'mid.fake123', threadId, e2ee: true };
  }

  getMessages(since, limit) {
    return this.store.since(since, limit);
  }

  async enterPin(pin) {
    this.pinCalls.push(pin);
    if (this.pinBehavior) return this.pinBehavior(pin);
    return { pinRequired: false };
  }

  async debugPage() {
    return {
      state: 'running',
      url: 'https://www.messenger.com/',
      title: 'Messenger',
      selectors: { loginEmail: false, loggedInIndicator: true, threadList: true, pinDialog: false, pinInput: false },
    };
  }
}

function seedMessages(bridge, count, threadId = 't1') {
  for (let i = 1; i <= count; i += 1) {
    bridge.store.add({
      id: `m${i}`,
      threadId,
      sender: `user${i}`,
      senderName: `User ${i}`,
      text: `hello ${i}`,
      timestamp: 1000 + i,
      isE2EE: true,
    });
  }
}

module.exports = { FakePage, FakeLocator, FakeContext, FakeChromium, FakeBridge, seedMessages };
