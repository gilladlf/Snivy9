'use strict';

/**
 * Playwright lifecycle for the Messenger web browser device.
 * The inbox is facebook.com/messages by default (the .facebook.com session
 * cookies only apply on facebook.com); BRIDGE_BASE_URL can point it at
 * messenger.com instead.
 *
 * The browser profile (BRIDGE_PROFILE_DIR) IS the E2EE device: Messenger's
 * device keys live in it after first setup. Always use
 * launchPersistentContext with the same profile dir — a fresh profile is a
 * new device (new key registration, contacts see "added a device" again).
 *
 * Playwright is NEVER required at module top level: createDriver accepts an
 * injected `chromium` launcher (tests pass a fake), and only lazy-requires
 * 'playwright' inside start() when no launcher was injected.
 */

const { allSelectors } = require('./selectors');
const { BridgeError } = require('./errors');

const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'];
const MAX_RESTARTS = 5;
const RESTART_WINDOW_MS = 10 * 60 * 1000;
const GOTO_TIMEOUT_MS = 60000;
// Session cookies are scoped to .facebook.com — visit that origin first (see launch()).
const FACEBOOK_URL = 'https://www.facebook.com';

// The Messenger inbox lives at the origin root on messenger.com, but under
// /messages on facebook.com (the default origin, where the .facebook.com
// session cookies apply).
function inboxUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return base.includes('facebook.com') ? `${base}/messages` : base;
}

// Runs inside the page (Playwright serializes it). Reports what the watcher
// can actually see on the open thread: whether its observer script is
// installed, how many message nodes exist, and how many carry an id (the
// watcher drops nodes without one). Sample texts show whether the thread's
// messages are visible in the DOM at all. bodyText/dialogText reveal WHY
// the pane is empty — a PIN prompt, a locked E2EE state, or a thread that
// never rendered — instead of guessing from selector booleans. Text only,
// no ids beyond the counts — the probe never leaves the bridge's own
// debug endpoint.
function probeThreadDom() {
  const nodes = Array.from(document.querySelectorAll('[data-testid="message"], [data-message-id]'));
  const withId = nodes.filter((n) => {
    const id = n.getAttribute('data-message-id') || n.getAttribute('id') || '';
    return id.trim() !== '';
  });
  const dialog = document.querySelector('div[role="dialog"]');
  const composer = document.querySelector('div[aria-label="Message"], div[contenteditable="true"][role="textbox"], [aria-label="Message"], div[contenteditable="true"]');
  return {
    observerInstalled: window.__bridgeObserverInstalled === true,
    messageNodes: nodes.length,
    messageNodesWithId: withId.length,
    sampleTexts: nodes.slice(-3).map((n) => (n.textContent || '').trim().slice(0, 80)),
    hasComposer: Boolean(composer),
    dialogText: dialog ? (dialog.textContent || '').trim().slice(0, 300) : null,
    bodyText: (document.body ? document.body.innerText || '' : '').trim().slice(0, 800),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createDriver({ chromium, config, logger = console, onFatal } = {}) {
  if (!config) throw new Error('createDriver requires a config object (see bridge/config.js)');

  let context = null;
  let page = null;
  let state = 'created'; // created | running | failed | stopped
  let stopping = false;
  // Last page/network errors, for /v1/debug diagnosis (bounded, newest last).
  // "Couldn't load chats" is a client-side failure — the cause is whichever
  // request failed or JS error fired, not the login state. URLs only, no
  // message content, no credentials.
  const MAX_PAGE_ERRORS = 20;
  const pageErrors = [];
  function recordPageError(entry) {
    pageErrors.push({ at: new Date().toISOString(), ...entry });
    while (pageErrors.length > MAX_PAGE_ERRORS) pageErrors.shift();
  }
  let pinRequired = false;
  let facebookLoginForm = null; // null = not checked yet; true/false = facebook.com showed its login form or not
  let sessionCookies = null;
  let restartTimes = [];
  let startedAt = null;

  async function anyVisible(selectors) {
    if (!page) return false;
    for (const selector of selectors) {
      try {
        const count = await page.locator(selector).count();
        if (count > 0) return true;
      } catch {
        // Locator errors mean "not visible" for our purposes.
      }
    }
    return false;
  }

  async function refreshPinState() {
    // A PIN prompt counts only when its dialog container AND an input are
    // both present, so a bare password field on the login page is not
    // mistaken for a secure-storage PIN prompt.
    const dialogVisible = await anyVisible(allSelectors('pinDialog'));
    const inputVisible = dialogVisible ? await anyVisible(allSelectors('pinInput')) : false;
    pinRequired = dialogVisible && inputVisible;
    return pinRequired;
  }

  function resolveChromium() {
    if (chromium) return chromium;
    try {
      return require('playwright').chromium;
    } catch {
      throw new Error(
        'playwright is not installed — run `npm install` (then `npx playwright install chromium`) on the machine that runs the bridge',
      );
    }
  }

  // Shared by launch() and renavigate(): visit facebook.com first (where the
  // .facebook.com session cookies apply), record whether its login form still
  // shows, then go to the Messenger inbox on the configured origin.
  async function navigateToMessenger() {
    // Session cookies are scoped to .facebook.com, and browsers never send
    // them to messenger.com (a different registrable domain). The earlier
    // facebook.com-first + SSO-carryover theory was DISPROVEN live on
    // 2026-11-21: /v1/debug showed facebookLoginForm:false (cookies valid on
    // facebook.com) yet messenger.com still showed its login form after 3
    // login attempts. So the bridge now stays on facebook.com, where the
    // cookies apply, and uses facebook.com/messages as the Messenger inbox.
    // If facebook.com still shows its login form, the cookies themselves are
    // stale — warn loudly so the operator refreshes account.txt instead of
    // restarting the bridge in vain.
    await page.goto(FACEBOOK_URL, { waitUntil: 'domcontentloaded', timeout: GOTO_TIMEOUT_MS });
    facebookLoginForm = await anyVisible(allSelectors('loginEmail'));
    if (facebookLoginForm) {
      // NOTE: this warning used to claim "after adding session cookies"
      // unconditionally — but it also fired when NO cookies were loaded
      // at all (no session file), which sent the operator down the
      // "refresh the cookies" path while the real fault was that the
      // session file was never read. Say which case this is.
      if (sessionCookies && sessionCookies.length > 0) {
        logger.warn('[driver] facebook.com still shows the login form after adding session cookies — the session cookies look stale/invalid; refresh account.txt with fresh cookies from the bot account and re-run setup-vps.sh');
      } else {
        logger.warn('[driver] facebook.com shows the login form and NO session cookies were loaded (no session file found) — the bridge cannot log in without a session file or an already-logged-in browser profile; check the [bridge] session-file log line above for the exact path it tried');
      }
    }
    await page.goto(inboxUrl(config.baseUrl), { waitUntil: 'domcontentloaded', timeout: GOTO_TIMEOUT_MS });
    await refreshPinState();
  }

  async function launch() {
    const launcher = resolveChromium();
    // NOTE (headless trade-off): stock headless Chromium leaks automation
    // signals (navigator.webdriver, CDP artefacts, SwiftShader WebGL), and
    // prior art (fbkit) runs headed Chrome by default, going headless only
    // after the E2EE PIN session is verified active. BRIDGE_HEADLESS=false
    // keeps this bridge headed; use it for first login and PIN entry.
    context = await launcher.launchPersistentContext(config.profileDir, {
      headless: config.headless,
      args: LAUNCH_ARGS,
    });
    if (sessionCookies && sessionCookies.length > 0) {
      await context.addCookies(sessionCookies);
      logger.info(`[driver] added ${sessionCookies.length} session cookies to the browser context`);
    } else {
      logger.warn('[driver] no session cookies to add — starting browser with the persistent profile only');
    }
    const pages = typeof context.pages === 'function' ? context.pages() : [];
    page = pages[0] || (await context.newPage());
    page.on('crash', () => void handleCrash('page crash'));
    page.on('close', () => {
      if (!stopping) void handleCrash('page closed unexpectedly');
    });
    // Capture the evidence for client-side load failures ("Couldn't load
    // chats"): console errors, page errors, failed requests, and HTTP
    // errors. The listeners never throw — diagnostics must not break the
    // page. Exposed via debugPage() as `errors`.
    if (typeof page.on === 'function') {
      page.on('console', (msg) => {
        try {
          if (msg && typeof msg.type === 'function' && msg.type() === 'error') {
            const text = typeof msg.text === 'function' ? msg.text() : String(msg);
            recordPageError({ kind: 'console', text: String(text).slice(0, 300) });
          }
        } catch { /* ignore */ }
      });
      page.on('pageerror', (err) => {
        recordPageError({ kind: 'pageerror', text: String(err && err.message ? err.message : err).slice(0, 300) });
      });
      page.on('requestfailed', (req) => {
        try {
          const url = typeof req.url === 'function' ? req.url() : '';
          const failure = req && typeof req.failure === 'function' ? req.failure() : null;
          recordPageError({ kind: 'requestfailed', url: String(url).slice(0, 300), text: failure && failure.errorText ? String(failure.errorText) : '' });
        } catch { /* ignore */ }
      });
      page.on('response', (res) => {
        try {
          const status = typeof res.status === 'function' ? res.status() : 0;
          if (status >= 400) {
            const url = typeof res.url === 'function' ? res.url() : '';
            recordPageError({ kind: 'http', status, url: String(url).slice(0, 300) });
          }
        } catch { /* ignore */ }
      });
    }
    await navigateToMessenger();
  }

  // Re-run the facebook.com → inbox navigation after a failed login attempt.
  // The bot's own MQTT login needed several retries on 2026-11-21 before
  // connecting, so one attempt is not the verdict — Bridge.start() retries
  // with this.
  async function renavigate() {
    if (!page || state !== 'running') {
      throw new BridgeError('BRIDGE_NOT_READY', 'browser is not running');
    }
    await navigateToMessenger();
  }

  async function handleCrash(reason) {
    if (stopping || state !== 'running') return;
    const now = Date.now();
    restartTimes = restartTimes.filter((t) => now - t < RESTART_WINDOW_MS);
    restartTimes.push(now);
    if (restartTimes.length > MAX_RESTARTS) {
      state = 'failed';
      const err = new Error(
        `browser crashed ${restartTimes.length} times in 10 minutes (${reason}) — giving up; restart the bridge manually`,
      );
      logger.error('[driver] ' + err.message);
      if (typeof onFatal === 'function') onFatal(err);
      return;
    }
    logger.warn(`[driver] ${reason} — restarting browser (restart ${restartTimes.length}/${MAX_RESTARTS} in 10 min)`);
    try {
      if (context) await context.close();
    } catch {
      // Best effort — the context may already be dead.
    }
    context = null;
    page = null;
    try {
      await launch();
    } catch (err) {
      state = 'failed';
      logger.error('[driver] restart failed: ' + err.message);
      if (typeof onFatal === 'function') onFatal(err);
    }
  }

  async function start(cookies) {
    if (state === 'running') return;
    if (cookies) sessionCookies = cookies;
    stopping = false;
    await launch();
    state = 'running';
    startedAt = Date.now();
  }

  async function stop() {
    stopping = true;
    try {
      if (context) await context.close();
    } catch {
      // Best effort.
    }
    context = null;
    page = null;
    state = 'stopped';
  }

  async function isLoggedIn() {
    if (!page || state !== 'running') return false;
    if (await anyVisible(allSelectors('loginEmail'))) return false;
    if (await anyVisible(allSelectors('loggedInIndicator'))) return true;
    if (await anyVisible(allSelectors('threadList'))) return true;
    return false;
  }

  async function waitForReady({ timeoutMs = 60000, intervalMs = 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const loggedIn = await isLoggedIn();
      await refreshPinState();
      if (loggedIn) return { loggedIn: true, pinRequired };
      if (Date.now() >= deadline) {
        throw new BridgeError(
          'BRIDGE_NOT_READY',
          'Messenger web did not reach a logged-in state in time — check the browser profile / session cookies',
        );
      }
      await sleep(intervalMs);
    }
  }

  /**
   * Type the secure-storage PIN into the page prompt. The PIN is passed to
   * the page and NEVER stored or logged. Callers must rate-limit attempts:
   * Meta's Backup Key Vault reportedly locks after 10 wrong guesses.
   *
   * Outcome detection (heuristic, needs live verification): after submitting,
   * the prompt is checked twice (settleMs apart). If the dialog + input are
   * still visible after both checks, the PIN is treated as rejected and a
   * PIN_INCORRECT error is thrown. A missing prompt (nothing submitted)
   * throws BRIDGE_NOT_READY instead, so it never burns a PIN attempt.
   */
  async function enterPin(pin, { settleMs = 2000 } = {}) {
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
      throw new BridgeError('BAD_REQUEST', 'PIN must be a 6-digit string');
    }
    if (!page || state !== 'running') {
      throw new BridgeError('BRIDGE_NOT_READY', 'browser is not running');
    }
    let filled = false;
    for (const selector of allSelectors('pinInput')) {
      try {
        const locator = page.locator(selector);
        if ((await locator.count()) === 0) continue;
        await locator.click();
        await locator.fill(pin);
        filled = true;
        break;
      } catch {
        // Try the next selector.
      }
    }
    if (!filled) {
      throw new BridgeError('BRIDGE_NOT_READY', 'PIN input not found — is the secure-storage dialog open?');
    }
    let submitted = false;
    for (const selector of allSelectors('pinSubmit')) {
      try {
        const locator = page.locator(selector);
        if ((await locator.count()) === 0) continue;
        await locator.click();
        submitted = true;
        break;
      } catch {
        // Try the next selector.
      }
    }
    if (!submitted && page.keyboard) await page.keyboard.press('Enter');
    await sleep(settleMs);
    await refreshPinState();
    if (pinRequired) {
      // One more settle — a slow network can leave the dialog open briefly
      // after a correct PIN. Still open after the second check: rejected.
      await sleep(settleMs);
      await refreshPinState();
    }
    if (pinRequired) {
      throw new BridgeError('PIN_INCORRECT', 'secure-storage PIN was rejected (dialog still open) — check the PIN on your phone before retrying');
    }
    return { pinRequired: false };
  }

  // Inspect the live page for login diagnosis: its URL, title, and which
  // of the login-state selectors currently match. Backs GET /v1/debug —
  // when the browser starts but never reaches a logged-in state, this tells
  // the operator whether the page sits on a login form, a checkpoint, or a
  // loaded Messenger UI with broken selectors. Never throws: a dead page
  // reports its driver state with no page info.
  async function debugPage() {
    if (!page) return { state, url: null, title: null, facebookLoginForm, selectors: {}, thread: null, errors: pageErrors.slice() };
    let url = null;
    let title = null;
    try { url = page.url(); } catch { /* page is dead */ }
    try { title = await page.title(); } catch { /* page is dead */ }
    const selectors = {};
    for (const key of ['loginEmail', 'loggedInIndicator', 'threadList', 'pinDialog', 'pinInput']) {
      selectors[key] = await anyVisible(allSelectors(key));
    }
    // What the watcher can actually see on the open thread: whether its
    // observer script is installed, how many message nodes exist, and how
    // many carry an id (nodes without one are dropped). When messagesSeen
    // stays 0 on an open thread, this pinpoints the cause — missing
    // observer, matching nothing, or nodes without ids.
    let thread = null;
    try { thread = await page.evaluate(probeThreadDom); } catch { /* page is dead */ }
    return { state, url, title, facebookLoginForm, selectors, thread, errors: pageErrors.slice() };
  }

  return {
    start,
    stop,
    renavigate,
    isLoggedIn,
    waitForReady,
    debugPage,
    enterPin,
    refreshPinState,
    getPage: () => page,
    getContext: () => context,
    get state() { return state; },
    get pinRequired() { return pinRequired; },
    get facebookLoginForm() { return facebookLoginForm; },
    get restartCount() { return restartTimes.length; },
    get startedAt() { return startedAt; },
  };
}

module.exports = { createDriver, probeThreadDom, LAUNCH_ARGS, MAX_RESTARTS, RESTART_WINDOW_MS };
