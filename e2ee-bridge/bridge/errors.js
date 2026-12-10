'use strict';

/**
 * Error codes for the bridge API. Every /v1/* failure uses one of these
 * codes (plus an HTTP status) so the bot can react distinctly — e.g.
 * NOT_E2EE means "this thread is not encrypted, use the normal bot path".
 */
const ERROR_CODES = Object.freeze({
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  THREAD_NOT_FOUND: 404,
  NOT_E2EE: 422,
  PIN_INCORRECT: 401,
  PIN_ATTEMPTS_EXCEEDED: 429,
  NOT_LOGGED_IN: 503,
  BRIDGE_NOT_READY: 503,
  SEND_TIMEOUT: 504,
  INTERNAL: 500,
});

class BridgeError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'BridgeError';
    this.code = Object.prototype.hasOwnProperty.call(ERROR_CODES, code) ? code : 'INTERNAL';
    this.status = ERROR_CODES[this.code];
  }
}

module.exports = { ERROR_CODES, BridgeError };
