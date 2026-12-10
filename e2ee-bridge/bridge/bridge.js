'use strict';

/**
 * Bridge — orchestrates driver + watcher + sender. This is the single place
 * the HTTP server talks to; the server never touches Playwright directly.
 */

const path = require('node:path');
const { createDriver } = require('./driver');
const { Watcher, MessageStore, threadIdFromUrl } = require('./watcher');
const { Watchdog } = require('./watchdog');
const { sendMessage } = require('./sender');
const { loadSessionCookies } = require('./session');
const { BridgeError } = require('./errors');

// Login attempts at startup: the bot's own MQTT login needed several
// retries on 2026-11-21 before connecting, so one 60s wait is not the
// verdict. Each retry re-navigates facebook.com → inbox before waiting again.
const LOGIN_ATTEMPTS = 3;

class Bridge {
  constructor({ config, driver, createWatcher, sendFn, logger = console } = {}) {
    if (!config) throw new Error('Bridge requires a config object (see bridge/config.js)');
    this.config = config;
    this.driver = driver || createDriver({ config, logger });
    // Default watcher wiring: attribute incoming messages to the thread the
    // page is currently showing (the observer reports threadId: null).
    // The provider runs inside Watcher.handle's try/catch, so a page without
    // url() (or a non-thread URL) just leaves threadId null — it never drops
    // the message. Single-thread limitation: only the open thread's messages
    // get a threadId (see docs/LIMITS.md §7).
    this.createWatcher = createWatcher || ((page, store) => new Watcher(page, store, {
      threadIdProvider: () => threadIdFromUrl(typeof page.url === 'function' ? page.url() : null),
    }));
    this.sendFn = sendFn || sendMessage;
    this.logger = logger;
    this.store = new MessageStore();
    this.watcher = null;
    this.watchdog = null;
    this.state = 'created'; // created | running | stopped
  }

  /**
   * (Re-)open the configured watched E2EE thread in the live page. Used
   * once at startup and by the watchdog whenever the page shows
   * "Couldn't load chats" — the watcher only sees the thread the page
   * shows, so a broken thread pane means messagesSeen stays 0 forever.
   * A failed navigation is a warning, not fatal: the watcher still runs
   * on whatever page is open.
   */
  async openWatchedThread() {
    if (!this.config.watchThreadId) return false;
    const page = this.driver.getPage();
    if (!page) return false;
    // The watcher only sees the thread the page currently shows; on
    // startup the driver lands on the inbox list (/messages), where no
    // thread is open and messagesSeen stays 0 forever, so the bot never
    // replies in the inbox. Open the configured E2EE thread first, so
    // the watcher observes it from the start. Facebook redirects a
    // non-E2EE id to its plain thread URL; threadIdFromUrl handles both
    // shapes.
    const threadUrl = `${this.config.baseUrl}/messages/e2ee/t/${encodeURIComponent(this.config.watchThreadId)}`;
    try {
      this.logger.info(`[bridge] opening watched thread ${this.config.watchThreadId}`);
      await page.goto(threadUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      return true;
    } catch (err) {
      this.logger.warn(`[bridge] could not open watched thread ${this.config.watchThreadId} — watcher will run on the current page instead`, err && err.message);
      return false;
    }
  }

  /** Re-navigate to the inbox, then re-open the watched thread. */
  async reloadWatchedThread() {
    if (typeof this.driver.renavigate === 'function') {
      await this.driver.renavigate();
    }
    return this.openWatchedThread();
  }

  async start() {
    if (this.state === 'running') return this.getStatus();
    // Resolve the session file to an absolute path and log it: a relative
    // value depends on the process working directory, and a stale
    // BRIDGE_SESSION_FILE inherited from the launcher used to make the
    // bridge look in the wrong place while the .env file said otherwise.
    // Logging the absolute path makes the next failure diagnosable from
    // this one line.
    const sessionPath = path.resolve(this.config.sessionFile);
    let cookies = null;
    try {
      cookies = loadSessionCookies(sessionPath);
      this.logger.info(`[bridge] loaded ${cookies.length} session cookies from ${sessionPath}`);
    } catch (err) {
      if (err.code === 'ENOENT') {
        // No session file is fine: a persistent profile that is already
        // logged in needs no cookie seeding.
        this.logger.warn(`[bridge] no session file found at ${sessionPath} — relying on the persistent browser profile for login`);
      } else {
        throw err;
      }
    }
    await this.driver.start(cookies);
    let ready = null;
    let lastError = null;
    for (let attempt = 1; attempt <= LOGIN_ATTEMPTS; attempt++) {
      try {
        ready = await this.driver.waitForReady();
        break;
      } catch (err) {
        lastError = err;
        if (attempt < LOGIN_ATTEMPTS) {
          this.logger.warn(`[bridge] login attempt ${attempt}/${LOGIN_ATTEMPTS} timed out — re-navigating and retrying`);
          if (typeof this.driver.renavigate === 'function') {
            await this.driver.renavigate();
          }
        }
      }
    }
    if (!ready) throw lastError;
    if (!ready.loggedIn) {
      throw new BridgeError(
        'NOT_LOGGED_IN',
        'Messenger web is not logged in — complete login in a headed browser first (see docs/SETUP.md)',
      );
    }
    const page = this.driver.getPage();
    await this.openWatchedThread();
    this.watcher = this.createWatcher(page, this.store);
    await this.watcher.start();
    // Page-health watchdog (see bridge/watchdog.js): the 2026-12-08
    // "Couldn't load chats" state survived a manual pm2 restart, and the
    // session then died outright — both are visible in the debug probe,
    // so the watchdog re-reads it on a timer and re-opens the thread or
    // reports the dead session without anyone watching /v1/debug by hand.
    if (this.config.watchdogEnabled !== false) {
      this.watchdog = new Watchdog({
        check: () => this.driver.debugPage(),
        reload: () => this.reloadWatchedThread(),
        logger: this.logger,
        intervalMs: this.config.watchdogIntervalMs || 60000,
        maxReloads: this.config.watchdogMaxReloads || 3,
      });
      this.watchdog.start();
    }
    this.state = 'running';
    return this.getStatus();
  }

  async stop() {
    if (this.watchdog) {
      try {
        this.watchdog.stop();
      } catch {
        // Best effort.
      }
      this.watchdog = null;
    }
    if (this.watcher) {
      try {
        await this.watcher.stop();
      } catch {
        // Best effort.
      }
      this.watcher = null;
    }
    if (this.driver) {
      try {
        await this.driver.stop();
      } catch {
        // Best effort.
      }
    }
    this.state = 'stopped';
  }

  async send(threadId, text, options = {}) {
    if (this.state !== 'running') {
      throw new BridgeError('BRIDGE_NOT_READY', 'bridge is not running');
    }
    const status = await this.getStatus();
    if (!status.loggedIn) {
      throw new BridgeError('NOT_LOGGED_IN', 'Messenger web is not logged in');
    }
    if (status.pinRequired) {
      throw new BridgeError(
        'BRIDGE_NOT_READY',
        'secure-storage PIN is required — unlock via POST /v1/pin first',
      );
    }
    return this.sendFn(this.driver.getPage(), threadId, text, {
      baseUrl: this.config.baseUrl,
      imagePath: options.imagePath,
      imageUrl: options.imageUrl,
      audioPath: options.audioPath,
      audioUrl: options.audioUrl,
      replyToMessageId: options.replyToMessageId,
    });
  }

  getMessages(since, limit) {
    return this.store.since(since, limit);
  }

  async getStatus() {
    let loggedIn = false;
    try {
      loggedIn = await this.driver.isLoggedIn();
    } catch {
      loggedIn = false;
    }
    const pinRequired = Boolean(this.driver && this.driver.pinRequired);
    const watcherRunning = Boolean(this.watcher && this.watcher.running);
    return {
      loggedIn,
      e2eeReady: loggedIn && !pinRequired && this.state === 'running' && watcherRunning,
      pinRequired,
      threads: this.store.threadIds().length,
      messagesSeen: this.store.size,
      watchdog: this.watchdog ? this.watchdog.getStatus() : { running: false, enabled: false },
    };
  }

  /**
   * Inspect the live browser page for login diagnosis (see driver.debugPage).
   * Safe to call when the browser is down — reports the bridge state with
   * no page info instead of throwing.
   */
  async debugPage() {
    if (this.driver && typeof this.driver.debugPage === 'function') {
      return this.driver.debugPage();
    }
    return { state: this.state, url: null, title: null, selectors: {} };
  }

  /**
   * Refresh the driver's cached pinRequired flag from the live page. The
   * flag is otherwise only refreshed on login / PIN entry, so a dialog that
   * appears after login stays invisible until this runs. Used by the
   * auto-unlock watcher before each poll round; safe to call when the
   * browser is down (returns false).
   */
  async refreshPinState() {
    if (this.driver && typeof this.driver.refreshPinState === 'function') {
      return this.driver.refreshPinState();
    }
    return Boolean(this.driver && this.driver.pinRequired);
  }

  async enterPin(pin) {
    if (!this.driver) throw new BridgeError('BRIDGE_NOT_READY', 'bridge is not running');
    return this.driver.enterPin(pin);
  }
}

module.exports = { Bridge };
