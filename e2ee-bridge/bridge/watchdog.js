'use strict';

/**
 * Page-health watchdog.
 *
 * Live 2026-12-08: the bridge page sat on the watched E2EE thread but
 * Messenger itself showed "Couldn't load chats / Refresh the Page to
 * reload them." — no message nodes, no composer, so the bot never replied
 * in the inbox. A manual `pm2 restart goat2` did NOT fix it: the page
 * reloaded into the same error state (notifications loaded, chat data did
 * not). Then the session died outright and the page landed on the Facebook
 * login page. Both states are visible in /v1/debug already
 * (thread.bodyText / url / selectors.loginEmail) — the watchdog just reads
 * that same probe on a timer and acts on it, so the operator does not have
 * to sit on /v1/debug by hand.
 *
 * Behaviour:
 * - 'chats-failed' (bodyText contains "Couldn't load chats"): re-open the
 *   watched thread (re-navigate). A send cannot work on a broken page
 *   anyway, so reloading cannot interrupt a working send. Bounded by
 *   maxReloads inside windowMs — after that it logs "giving up" and only
 *   keeps reporting, so a systematic block does not turn into an infinite
 *   reload loop hammering Facebook.
 * - 'logged-out' (login-page URL or loginEmail selector): the session is
 *   dead. Reloading the login page is pointless — no reload is attempted.
 *   It logs the exact manual fix once (rebuild session.json from the bot's
 *   account.txt, restart) and reports sessionDead in getStatus() until a
 *   later check sees a healthy page again.
 * - 'ok': nothing to do; clears the logged-out flag and the reload budget
 *   keeps its window (reloads older than windowMs fall out).
 *
 * Pure parts (classifyPage) are unit-tested without a browser. The timer
 * is injectable so tests can drive checkOnce() directly.
 */

const CHATS_FAILED_TEXT = "Couldn't load chats";

/**
 * Pure: classify a /v1/debug-style probe into 'ok' | 'chats-failed' |
 * 'logged-out'. Never throws on bad input.
 */
function classifyPage(debug) {
  if (!debug || typeof debug !== 'object') return 'ok';
  const url = typeof debug.url === 'string' ? debug.url : '';
  const selectors = debug.selectors && typeof debug.selectors === 'object' ? debug.selectors : {};
  if (/\/login\//.test(url) || selectors.loginEmail === true) return 'logged-out';
  const thread = debug.thread && typeof debug.thread === 'object' ? debug.thread : null;
  const body = thread && typeof thread.bodyText === 'string' ? thread.bodyText : '';
  if (body.includes(CHATS_FAILED_TEXT)) return 'chats-failed';
  return 'ok';
}

class Watchdog {
  constructor({
    check,
    reload,
    logger = console,
    intervalMs = 60000,
    maxReloads = 3,
    windowMs = 10 * 60 * 1000,
    timer = { setInterval, clearInterval },
  } = {}) {
    if (typeof check !== 'function') throw new Error('Watchdog requires a check function (returns a debug probe)');
    if (typeof reload !== 'function') throw new Error('Watchdog requires a reload function (re-opens the watched thread)');
    this.check = check;
    this.reload = reload;
    this.logger = logger;
    this.intervalMs = intervalMs;
    this.maxReloads = maxReloads;
    this.windowMs = windowMs;
    this.timer = timer;
    this.running = false;
    this.timerId = null;
    this.reloadTimes = [];
    this.reloadsGivenUp = false;
    this.sessionDead = false;
    this.sessionDeadLogged = false;
    this.lastProblem = null;
    this.lastCheckAt = null;
    this.totalReloads = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.timerId = this.timer.setInterval(() => {
      this.checkOnce().catch(() => { /* checkOnce logs its own failures */ });
    }, this.intervalMs);
    if (this.timerId && typeof this.timerId.unref === 'function') this.timerId.unref();
  }

  stop() {
    if (this.timerId !== null) {
      try { this.timer.clearInterval(this.timerId); } catch { /* ignore */ }
      this.timerId = null;
    }
    this.running = false;
  }

  /** One check round. Safe to call directly in tests; never throws. */
  async checkOnce() {
    let probe;
    try {
      probe = await this.check();
    } catch (err) {
      this.logger.warn('[watchdog] health check failed: ' + (err && err.message ? err.message : String(err)));
      return { problem: 'check-failed' };
    }
    this.lastCheckAt = new Date().toISOString();
    const problem = classifyPage(probe);
    this.lastProblem = problem;
    if (problem === 'ok') {
      if (this.sessionDead) {
        this.logger.info('[watchdog] page healthy again — session looks alive');
        this.sessionDead = false;
        this.sessionDeadLogged = false;
      }
      return { problem };
    }
    if (problem === 'logged-out') {
      this.sessionDead = true;
      if (!this.sessionDeadLogged) {
        this.sessionDeadLogged = true;
        this.logger.error('[watchdog] SESSION DEAD — bridge page is on the Facebook login page, no reload will fix this. Rebuild session.json from the bot account.txt and restart: node scripts/account-to-session.js ../account.txt ./session.json && cp ./session.json ../session.json && pm2 restart goat2');
      }
      return { problem };
    }
    // 'chats-failed': re-open the watched thread, within the reload budget.
    const now = Date.now();
    this.reloadTimes = this.reloadTimes.filter((t) => now - t < this.windowMs);
    if (this.reloadTimes.length >= this.maxReloads) {
      if (!this.reloadsGivenUp) {
        this.reloadsGivenUp = true;
        this.logger.error(`[watchdog] giving up: "Couldn't load chats" persisted after ${this.maxReloads} reloads in ${Math.round(this.windowMs / 60000)} min — this is systematic (headless detection or a VPS-network block on Facebook chat endpoints), not transient. Manual step needed: headed login via scripts/first-login.js, or another route.`);
      }
      return { problem, reloaded: false };
    }
    try {
      await this.reload();
    } catch (err) {
      this.logger.warn('[watchdog] reload failed: ' + (err && err.message ? err.message : String(err)));
      return { problem, reloaded: false };
    }
    this.reloadTimes.push(now);
    this.totalReloads += 1;
    this.reloadsGivenUp = false;
    this.logger.warn(`[watchdog] "Couldn't load chats" seen — re-opened watched thread (reload ${this.reloadTimes.length}/${this.maxReloads} in ${Math.round(this.windowMs / 60000)} min)`);
    return { problem, reloaded: true };
  }

  getStatus() {
    return {
      running: this.running,
      intervalMs: this.intervalMs,
      maxReloads: this.maxReloads,
      reloadsInWindow: this.reloadTimes.length,
      totalReloads: this.totalReloads,
      reloadsGivenUp: this.reloadsGivenUp,
      sessionDead: this.sessionDead,
      lastProblem: this.lastProblem,
      lastCheckAt: this.lastCheckAt,
    };
  }
}

module.exports = { Watchdog, classifyPage, CHATS_FAILED_TEXT };
