'use strict';

/**
 * E2EEBridgeClient — zero-dependency Node client for the messenger-e2ee-bridge
 * local HTTP API (see server.js for the server side).
 *
 * Uses the global fetch (Node 22+). No npm dependencies, so this file can be
 * copied into the bot repo as-is (see docs/INTEGRATION.md).
 *
 * BOT-TREE COPY: this file is the copy of the bridge repo's
 * bridge/client/e2ee-bridge-client.js (~/workspace/messenger-e2ee-bridge/),
 * kept in sync by hand. Do not edit the API here — change it in the bridge
 * repo and re-copy.
 *
 * Every failed call throws a BridgeClientError with:
 *   - .code   — the bridge's error code (BAD_REQUEST, UNAUTHORIZED,
 *               THREAD_NOT_FOUND, NOT_E2EE, PIN_ATTEMPTS_EXCEEDED,
 *               NOT_LOGGED_IN, BRIDGE_NOT_READY, SEND_TIMEOUT, INTERNAL), or
 *               'BRIDGE_UNREACHABLE' (client-side only: the bridge could not
 *               be reached at all, or the request timed out — treat it like
 *               BRIDGE_NOT_READY: log and skip, never crash the bot).
 *   - .status — the HTTP status code (0 when the bridge was unreachable).
 *   - .message — the bridge's message, or a transport error description.
 *
 * Usage example (fake values only — never put a real key in source):
 *
 *   const { E2EEBridgeClient, BridgeClientError } = require('./e2ee-bridge-client');
 *
 *   const bridge = new E2EEBridgeClient({
 *     baseUrl: 'http://127.0.0.1:8083',
 *     apiKey: process.env.E2EE_BRIDGE_API_KEY, // never committed, never logged
 *   });
 *
 *   const health = await bridge.health();          // { ok, status, loggedIn, e2eeReady, uptime }
 *   const status = await bridge.status();          // { ok, loggedIn, e2eeReady, pinRequired, threads, messagesSeen }
 *   const sent = await bridge.send('1234567890123456', 'hello from the bot');
 *   const inbox = await bridge.messages('mid.1234567890', 50);
 *   await bridge.unlock('123456');                 // secure-storage PIN (6 digits)
 *
 *   try {
 *     await bridge.send(threadId, text);
 *   } catch (err) {
 *     if (err instanceof BridgeClientError && err.code === 'NOT_E2EE') {
 *       // Thread is not encrypted — fall back to the normal send path.
 *     }
 *     throw err;
 *   }
 */

const DEFAULT_TIMEOUT_MS = 180000; // sends can take a while: up to 3 attempts x 30 s confirmation

class BridgeClientError extends Error {
  /**
   * @param {string} message
   * @param {string} code - bridge error code, or 'BRIDGE_UNREACHABLE'
   * @param {number} [status=0] - HTTP status (0 when unreachable)
   */
  constructor(message, code, status = 0) {
    super(message || code);
    this.name = 'BridgeClientError';
    this.code = code;
    this.status = status;
  }
}

class E2EEBridgeClient {
  /**
   * @param {object} options
   * @param {string} options.baseUrl - bridge API base URL, e.g. 'http://127.0.0.1:8083'
   * @param {string} options.apiKey - BRIDGE_API_KEY (sent as the x-api-key header)
   * @param {number} [options.timeoutMs=180000] - per-request timeout in ms
   */
  constructor({ baseUrl, apiKey, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new Error('E2EEBridgeClient requires baseUrl (e.g. http://127.0.0.1:8083)');
    }
    if (typeof apiKey !== 'string' || !apiKey) {
      throw new Error('E2EEBridgeClient requires apiKey (BRIDGE_API_KEY)');
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Low-level request helper. Throws BridgeClientError on any failure.
   * @private
   */
  async request(path, { method = 'GET', body, timeoutMs } = {}) {
    const url = `${this.baseUrl}${path}`;
    const headers = { 'x-api-key': this.apiKey };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new BridgeClientError(
        timedOut
          ? `bridge request timed out after ${timeoutMs ?? this.timeoutMs} ms: ${method} ${path}`
          : `could not reach the bridge at ${url}: ${err.message}`,
        'BRIDGE_UNREACHABLE',
        0,
      );
    }
    let parsed = {};
    try {
      parsed = await res.json();
    } catch {
      // Non-JSON body: fall through with {} — the status still tells us it failed.
    }
    if (!res.ok) {
      throw new BridgeClientError(
        (parsed && parsed.message) || `bridge request failed: ${method} ${path} (HTTP ${res.status})`,
        (parsed && parsed.code) || 'INTERNAL',
        res.status,
      );
    }
    return parsed;
  }

  /**
   * GET /health — open endpoint (no API key needed, but harmless to send).
   * @returns {Promise<{ok: boolean, status: 'ok'|'degraded'|'not_ready', loggedIn: boolean, e2eeReady: boolean, uptime: number}>}
   */
  async health() {
    return this.request('/health');
  }

  /**
   * GET /v1/status — full bridge state.
   * @returns {Promise<{ok: boolean, loggedIn: boolean, e2eeReady: boolean, pinRequired: boolean, threads: number, messagesSeen: number}>}
   */
  async status() {
    return this.request('/v1/status');
  }

  /**
   * POST /v1/send — send a message into an E2EE thread.
   * @param {string} threadId
   * @param {string} text - max 20,000 characters (server-enforced)
   * @param {object} [options]
   * @param {number} [options.timeoutMs] - per-call timeout override
   * @returns {Promise<{ok: boolean, messageId: string, threadId: string, e2ee: boolean}>}
   */
  async send(threadId, text, options = {}) {
    const body = { threadId, text };
    if (typeof options.imageUrl === 'string' && options.imageUrl) body.imageUrl = options.imageUrl;
    if (typeof options.imagePath === 'string' && options.imagePath) body.imagePath = options.imagePath;
    if (typeof options.audioUrl === 'string' && options.audioUrl) body.audioUrl = options.audioUrl;
    if (typeof options.audioPath === 'string' && options.audioPath) body.audioPath = options.audioPath;
    if (typeof options.replyToMessageId === 'string' && options.replyToMessageId) body.replyToMessageId = options.replyToMessageId;
    return this.request('/v1/send', {
      method: 'POST',
      body,
      timeoutMs: options.timeoutMs,
    });
  }

  /**
   * GET /v1/messages — messages after a cursor id.
   * @param {string|null} [since=null] - last-seen message id; null/unknown returns from the start
   * @param {number} [limit=50] - server default 50, max 200
   * @returns {Promise<{ok: boolean, messages: Array<{id: string, threadId: string|null, sender: string|null, senderName: string|null, text: string, timestamp: number, isE2EE: boolean}>}>}
   */
  async messages(since = null, limit = 50) {
    const params = new URLSearchParams();
    if (since) params.set('since', since);
    if (limit !== undefined && limit !== null) params.set('limit', String(limit));
    const query = params.toString();
    return this.request(query ? `/v1/messages?${query}` : '/v1/messages');
  }

  /**
   * POST /v1/pin — submit the 6-digit secure-storage PIN.
   * Max 3 failed attempts per bridge process, then 429 until restart.
   * @param {string} pin - exactly 6 digits
   * @returns {Promise<{ok: boolean, pinRequired: boolean}>}
   */
  async unlock(pin) {
    return this.request('/v1/pin', { method: 'POST', body: { pin } });
  }
}

module.exports = { E2EEBridgeClient, BridgeClientError, DEFAULT_TIMEOUT_MS };
