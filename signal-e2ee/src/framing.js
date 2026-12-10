'use strict';

/**
 * framing.js — The framing pieces that are known and locally testable.
 *
 * Honest scope: this file contains ONLY things that can be verified
 * locally, without guessing any Facebook wire format. It does NOT
 * implement Facebook's wire format, and nothing here should be mistaken
 * for it. See RESEARCH.md for what is known vs unknown.
 *
 * What IS in here
 * ----------------
 * 1. A LOCAL Signal envelope (encodeEnvelope / decodeEnvelope).
 *    Wraps the { type: 'prekey'|'whisper', bytes } object that
 *    Session.encrypt() returns into a self-describing, JSON-safe object
 *    (sender/recipient device, thread id, message type, base64
 *    ciphertext). This is a test/local-transport envelope ONLY — it is
 *    NOT Facebook's MessageApplication / SubProtocolPayload /
 *    MessageTransport / WA-binary v=3 framing. Facebook's framing is
 *    documented in RESEARCH.md §3; its full field layout is UNKNOWN,
 *    so no attempt is made to reproduce it here.
 * 2. Franking helpers as pure functions (computeTF / computeRF).
 *    These implement ONLY the published formulas from Meta's E2EE
 *    Overview whitepaper (pp.18–19) and whatsmeow's sendfb.go:
 *      TF = HMAC-SHA256(NF, M)
 *      RF = HMAC-SHA256(KF, TF ‖ context)
 *    The caller supplies NF, KF, the message bytes, and the context
 *    bytes. The actual NF/KF keys and the exact context bytes Facebook
 *    uses are UNKNOWN, so these helpers are UNTESTED against Facebook —
 *    they are verified here only for determinism and for matching an
 *    independent HMAC-SHA256 computation.
 * 3. Prekey-bundle serialization helpers (encodePreKeyBundle /
 *    decodePreKeyBundle). These only JSON-encode / validate the bundle
 *    object that Party.buildPreKeyBundle() already produces in
 *    src/signal.js — they do not duplicate or replace its logic, and
 *    they are NOT Facebook's prekey-fetch wire format (which is
 *    UNKNOWN; see RESEARCH.md §2).
 *
 * What is deliberately NOT in here (do not add by guessing)
 * ---------------------------------------------------------
 * - ICDC client (fb_icdc_fetch / fb_register_v2) — request bodies,
 *   headers, and the Facebook register URL are UNKNOWN.
 * - Noise WebSocket transport (Noise_XX_25519_AESGCM_SHA256) — the
 *   Facebook E2EE websocket URL and how it is authenticated (CAT)
 *   are UNKNOWN.
 * - WA-binary codec / MessageApplication protobuf framing — full field
 *   layout is UNKNOWN.
 * - MQTT E2EE handling — E2EE does NOT travel over MQTT (see
 *   RESEARCH.md §3); there is nothing to implement here.
 * - PIN / Backup Key Vault flow — the PIN authenticates to Meta's
 *   Backup Key Vault; its API is UNKNOWN.
 * - Any call to a Facebook endpoint. There are no network calls in
 *   this file at all.
 *
 * API
 * ---
 *   encodeEnvelope({ senderName, senderDeviceId, recipientName,
 *                    recipientDeviceId, threadId, type, bytes })
 *                    -> plain JSON-safe object { v: 1, sender, recipient,
 *                       threadId, type, ciphertext }
 *   decodeEnvelope(envelope) -> { senderName, senderDeviceId,
 *                    recipientName, recipientDeviceId, threadId, type,
 *                    bytes: Buffer }   (accepts the object or its JSON string)
 *   encodeEnvelopeString(fields) -> JSON string
 *   decodeEnvelopeString(json)   -> same as decodeEnvelope
 *   encodePreKeyBundle(bundle)   -> JSON string
 *   decodePreKeyBundle(input)    -> validated bundle object
 *   computeTF(nfKey, messageBytes)            -> Buffer (32 bytes)
 *   computeRF(kfKey, tfBytes, contextBytes)   -> Buffer (32 bytes)
 */

const crypto = require('node:crypto');

const ENVELOPE_VERSION = 1;
const MESSAGE_TYPES = ['prekey', 'whisper'];

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isValidDeviceId(value) {
  return Number.isInteger(value) && value >= 1 && value <= 127;
}

function toBuffer(value, field) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  throw new Error(`framing: ${field} must be a Buffer, Uint8Array, or string`);
}

/** Strict base64: Buffer.from() silently accepts garbage, so re-encode and compare. */
function fromB64Strict(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`framing: ${field} must be a non-empty base64 string`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error(`framing: ${field} is not valid base64`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) {
    throw new Error(`framing: ${field} is not valid base64`);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Local Signal envelope (LOCAL ONLY — NOT Facebook's wire format)
// ---------------------------------------------------------------------------

/**
 * Wrap a Session.encrypt() result into a self-describing envelope.
 *
 * @param {object} fields
 * @param {string} fields.senderName
 * @param {number} fields.senderDeviceId 1..127
 * @param {string} fields.recipientName
 * @param {number} fields.recipientDeviceId 1..127
 * @param {string} fields.threadId opaque thread identifier (caller-chosen)
 * @param {string} fields.type 'prekey' | 'whisper'
 * @param {Buffer|Uint8Array} fields.bytes ciphertext bytes
 * @returns {object} JSON-safe envelope (safe to JSON.stringify)
 */
function encodeEnvelope(fields) {
  if (!fields || typeof fields !== 'object') {
    throw new Error('framing: encodeEnvelope requires a fields object');
  }
  const {
    senderName,
    senderDeviceId,
    recipientName,
    recipientDeviceId,
    threadId,
    type,
    bytes,
  } = fields;
  if (!isNonEmptyString(senderName)) {
    throw new Error('framing: senderName must be a non-empty string');
  }
  if (!isValidDeviceId(senderDeviceId)) {
    throw new Error('framing: senderDeviceId must be an integer 1..127');
  }
  if (!isNonEmptyString(recipientName)) {
    throw new Error('framing: recipientName must be a non-empty string');
  }
  if (!isValidDeviceId(recipientDeviceId)) {
    throw new Error('framing: recipientDeviceId must be an integer 1..127');
  }
  if (!isNonEmptyString(threadId)) {
    throw new Error('framing: threadId must be a non-empty string');
  }
  if (!MESSAGE_TYPES.includes(type)) {
    throw new Error(`framing: type must be one of ${MESSAGE_TYPES.join(', ')}, got ${JSON.stringify(type)}`);
  }
  const ciphertext = toBuffer(bytes, 'bytes');
  if (ciphertext.length === 0) {
    throw new Error('framing: bytes must not be empty');
  }
  return {
    v: ENVELOPE_VERSION,
    sender: { name: senderName, deviceId: senderDeviceId },
    recipient: { name: recipientName, deviceId: recipientDeviceId },
    threadId,
    type,
    ciphertext: ciphertext.toString('base64'),
  };
}

/**
 * Decode an envelope produced by encodeEnvelope(). Accepts the plain
 * object or its JSON string. Throws on truncated/corrupt input:
 * wrong version, missing/ mistyped fields, invalid base64, empty
 * ciphertext, or an unknown message type.
 */
function decodeEnvelope(input) {
  let envelope = input;
  if (typeof input === 'string') {
    try {
      envelope = JSON.parse(input);
    } catch (err) {
      throw new Error(`framing: envelope is not valid JSON: ${err.message}`);
    }
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('framing: envelope must be an object or a JSON string');
  }
  if (envelope.v !== ENVELOPE_VERSION) {
    throw new Error(
      `framing: unsupported envelope version ${JSON.stringify(envelope.v)} (expected ${ENVELOPE_VERSION})`,
    );
  }
  const { sender, recipient, threadId, type, ciphertext } = envelope;
  if (!sender || !isNonEmptyString(sender.name) || !isValidDeviceId(sender.deviceId)) {
    throw new Error('framing: envelope sender must have a non-empty name and deviceId 1..127');
  }
  if (!recipient || !isNonEmptyString(recipient.name) || !isValidDeviceId(recipient.deviceId)) {
    throw new Error('framing: envelope recipient must have a non-empty name and deviceId 1..127');
  }
  if (!isNonEmptyString(threadId)) {
    throw new Error('framing: envelope threadId must be a non-empty string');
  }
  if (!MESSAGE_TYPES.includes(type)) {
    throw new Error(`framing: envelope type must be one of ${MESSAGE_TYPES.join(', ')}, got ${JSON.stringify(type)}`);
  }
  const bytes = fromB64Strict(ciphertext, 'ciphertext');
  if (bytes.length === 0) {
    throw new Error('framing: envelope ciphertext must not be empty');
  }
  return {
    senderName: sender.name,
    senderDeviceId: sender.deviceId,
    recipientName: recipient.name,
    recipientDeviceId: recipient.deviceId,
    threadId,
    type,
    bytes,
  };
}

function encodeEnvelopeString(fields) {
  return JSON.stringify(encodeEnvelope(fields));
}

function decodeEnvelopeString(json) {
  if (typeof json !== 'string') {
    throw new Error('framing: decodeEnvelopeString requires a JSON string');
  }
  return decodeEnvelope(json);
}

// ---------------------------------------------------------------------------
// Prekey-bundle serialization (validation + JSON only; the bundle itself
// is built by Party.buildPreKeyBundle() in src/signal.js)
// ---------------------------------------------------------------------------

const BUNDLE_BASE64_FIELDS = [
  'identityKey',
  'signedPreKey',
  'signedPreKeySignature',
  'kyberPreKey',
  'kyberPreKeySignature',
];

/** JSON-encode a bundle from Party.buildPreKeyBundle(). */
function encodePreKeyBundle(bundle) {
  // Validate first so a malformed bundle fails here, not on the far side.
  decodePreKeyBundle(bundle);
  return JSON.stringify(bundle);
}

/**
 * Validate a prekey bundle (object or JSON string) and return a clean
 * copy. Checks presence and types of every field; base64 fields must
 * decode strictly. Does NOT verify signatures — that happens when the
 * bundle is processed by Party.startSessionFromBundle().
 */
function decodePreKeyBundle(input) {
  let bundle = input;
  if (typeof input === 'string') {
    try {
      bundle = JSON.parse(input);
    } catch (err) {
      throw new Error(`framing: bundle is not valid JSON: ${err.message}`);
    }
  }
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new Error('framing: bundle must be an object or a JSON string');
  }
  if (!Number.isInteger(bundle.registrationId) || bundle.registrationId < 1) {
    throw new Error('framing: bundle registrationId must be a positive integer');
  }
  if (!isValidDeviceId(bundle.deviceId)) {
    throw new Error('framing: bundle deviceId must be an integer 1..127');
  }
  for (const field of BUNDLE_BASE64_FIELDS) {
    fromB64Strict(bundle[field], `bundle.${field}`);
  }
  if (!Number.isInteger(bundle.signedPreKeyId) || bundle.signedPreKeyId < 1) {
    throw new Error('framing: bundle signedPreKeyId must be a positive integer');
  }
  if (!Number.isInteger(bundle.kyberPreKeyId) || bundle.kyberPreKeyId < 1) {
    throw new Error('framing: bundle kyberPreKeyId must be a positive integer');
  }
  if (bundle.preKeyId !== null && (!Number.isInteger(bundle.preKeyId) || bundle.preKeyId < 1)) {
    throw new Error('framing: bundle preKeyId must be null or a positive integer');
  }
  if (bundle.preKey !== null) {
    fromB64Strict(bundle.preKey, 'bundle.preKey');
  }
  if ((bundle.preKeyId === null) !== (bundle.preKey === null)) {
    throw new Error('framing: bundle preKeyId and preKey must both be null or both be present');
  }
  return { ...bundle };
}

// ---------------------------------------------------------------------------
// Franking — published formulas ONLY (Meta E2EE Overview, pp.18–19)
//   TF = HMAC-SHA256(NF, M)
//   RF = HMAC-SHA256(KF, TF ‖ context)
// NF is a random 256-bit nonce (32 bytes) chosen by the sender; KF is
// Meta's franking key. The real NF/KF values and the exact context
// bytes are UNKNOWN, so these functions are untested against Facebook.
// They are pure HMAC-SHA256 and are verified here only against an
// independent HMAC computation (see tests/framing.test.js).
// ---------------------------------------------------------------------------

function require32ByteKey(key, name) {
  const buf = toBuffer(key, name);
  if (buf.length !== 32) {
    throw new Error(`framing: ${name} must be exactly 32 bytes, got ${buf.length}`);
  }
  return buf;
}

/**
 * Compute the franking tag TF = HMAC-SHA256(NF, M).
 * @param {Buffer|Uint8Array} nfKey 32-byte nonce key NF (caller-supplied)
 * @param {Buffer|Uint8Array|string} messageBytes the serialized message M
 * @returns {Buffer} 32-byte tag
 */
function computeTF(nfKey, messageBytes) {
  const nf = require32ByteKey(nfKey, 'nfKey');
  const message = toBuffer(messageBytes, 'messageBytes');
  return crypto.createHmac('sha256', nf).update(message).digest();
}

/**
 * Compute the reporting tag RF = HMAC-SHA256(KF, TF ‖ context).
 * @param {Buffer|Uint8Array} kfKey 32-byte Meta franking key KF (caller-supplied)
 * @param {Buffer|Uint8Array} tfBytes 32-byte TF from computeTF()
 * @param {Buffer|Uint8Array|string} contextBytes context bytes (caller-supplied; may be empty)
 * @returns {Buffer} 32-byte tag
 */
function computeRF(kfKey, tfBytes, contextBytes) {
  const kf = require32ByteKey(kfKey, 'kfKey');
  const tf = toBuffer(tfBytes, 'tfBytes');
  if (tf.length !== 32) {
    throw new Error(`framing: tfBytes must be exactly 32 bytes, got ${tf.length}`);
  }
  const context = contextBytes === undefined ? Buffer.alloc(0) : toBuffer(contextBytes, 'contextBytes');
  return crypto.createHmac('sha256', kf).update(tf).update(context).digest();
}

module.exports = {
  ENVELOPE_VERSION,
  MESSAGE_TYPES,
  encodeEnvelope,
  decodeEnvelope,
  encodeEnvelopeString,
  decodeEnvelopeString,
  encodePreKeyBundle,
  decodePreKeyBundle,
  computeTF,
  computeRF,
};
