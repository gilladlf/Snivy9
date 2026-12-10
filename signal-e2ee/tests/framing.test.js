'use strict';

/**
 * tests/framing.test.js — local envelope, bundle serialization, franking.
 *
 * Run:  node --test tests/framing.test.js     (or: npm test)
 *
 * Covers: envelope encode/decode round-trip, rejection of truncated /
 * corrupt input, franking determinism (same inputs -> same outputs,
 * different inputs -> different outputs, verified against an
 * independent HMAC-SHA256 computation), bundle encode/decode, and a
 * full local flow (two Parties, bundle exchange, encrypt -> envelope
 * -> de-envelope -> decrypt).
 *
 * Scope reminder: the envelope here is a LOCAL test envelope, NOT
 * Facebook's wire format, and the franking helpers implement only the
 * published formulas with caller-supplied keys — they are untested
 * against Facebook (the real NF/KF keys and context bytes are
 * UNKNOWN; see RESEARCH.md).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { Party } = require('../src/signal');
const {
  encodeEnvelope,
  decodeEnvelope,
  encodeEnvelopeString,
  decodeEnvelopeString,
  encodePreKeyBundle,
  decodePreKeyBundle,
  computeTF,
  computeRF,
} = require('../src/framing');

function validEnvelopeFields(overrides = {}) {
  return {
    senderName: 'alice',
    senderDeviceId: 1,
    recipientName: 'bob',
    recipientDeviceId: 2,
    threadId: 'thread-123',
    type: 'prekey',
    bytes: Buffer.from('ciphertext-bytes-here'),
    ...overrides,
  };
}

test('envelope encode/decode round-trip (object and JSON string)', () => {
  const fields = validEnvelopeFields();
  const envelope = encodeEnvelope(fields);
  assert.equal(envelope.v, 1);
  assert.equal(envelope.type, 'prekey');
  assert.equal(envelope.threadId, 'thread-123');
  // JSON-safe: only strings/numbers/objects, no Buffers.
  assert.equal(typeof envelope.ciphertext, 'string');
  JSON.stringify(envelope);

  const decoded = decodeEnvelope(envelope);
  assert.equal(decoded.senderName, 'alice');
  assert.equal(decoded.senderDeviceId, 1);
  assert.equal(decoded.recipientName, 'bob');
  assert.equal(decoded.recipientDeviceId, 2);
  assert.equal(decoded.threadId, 'thread-123');
  assert.equal(decoded.type, 'prekey');
  assert.ok(decoded.bytes.equals(Buffer.from('ciphertext-bytes-here')));

  // Same via the JSON-string helpers.
  const json = encodeEnvelopeString(fields);
  assert.equal(typeof json, 'string');
  assert.ok(decodeEnvelopeString(json).bytes.equals(Buffer.from('ciphertext-bytes-here')));
  // decodeEnvelope also accepts the JSON string directly.
  assert.ok(decodeEnvelope(json).bytes.equals(Buffer.from('ciphertext-bytes-here')));
});

test('envelope rejects truncated / corrupt input', () => {
  const good = encodeEnvelope(validEnvelopeFields());

  // Truncated base64 ciphertext (cut to a length that is not a
  // multiple of 4 — a cut to a multiple of 4 would still be valid
  // base64, just shorter, and no decoder can detect that).
  assert.throws(
    () => decodeEnvelope({ ...good, ciphertext: good.ciphertext.slice(0, 7) }),
    /ciphertext/,
  );
  assert.throws(
    () => decodeEnvelope({ ...good, ciphertext: good.ciphertext.slice(0, -3) }),
    /ciphertext/,
  );
  // Invalid base64 characters.
  assert.throws(
    () => decodeEnvelope({ ...good, ciphertext: '!!!not-base64!!!' }),
    /base64/,
  );
  // Truncated JSON string.
  const json = encodeEnvelopeString(validEnvelopeFields());
  assert.throws(() => decodeEnvelopeString(json.slice(0, json.length / 2)), /JSON/);
  // Not JSON at all.
  assert.throws(() => decodeEnvelopeString('this is not json'), /JSON/);
  // Wrong version.
  assert.throws(() => decodeEnvelope({ ...good, v: 2 }), /version/);
  assert.throws(() => decodeEnvelope({ ...good, v: undefined }), /version/);
  // Missing / mistyped fields.
  assert.throws(() => decodeEnvelope({ ...good, threadId: '' }), /threadId/);
  assert.throws(() => decodeEnvelope({ ...good, threadId: undefined }), /threadId/);
  assert.throws(() => decodeEnvelope({ ...good, sender: { name: 'alice' } }), /sender/);
  assert.throws(() => decodeEnvelope({ ...good, recipient: null }), /recipient/);
  // Unknown message type.
  assert.throws(() => decodeEnvelope({ ...good, type: 'senderkey' }), /type/);
  assert.throws(() => encodeEnvelope(validEnvelopeFields({ type: 'senderkey' })), /type/);
  // Invalid device ids.
  assert.throws(() => encodeEnvelope(validEnvelopeFields({ senderDeviceId: 0 })), /[Dd]eviceId/);
  assert.throws(() => encodeEnvelope(validEnvelopeFields({ recipientDeviceId: 128 })), /[Dd]eviceId/);
  // Empty ciphertext.
  assert.throws(() => encodeEnvelope(validEnvelopeFields({ bytes: Buffer.alloc(0) })), /empty/);
  // Null / non-object input.
  assert.throws(() => decodeEnvelope(null), /envelope/);
  assert.throws(() => decodeEnvelope(42), /envelope/);
});

test('franking is deterministic, input-sensitive, and matches independent HMAC-SHA256', () => {
  const nf = crypto.randomBytes(32);
  const kf = crypto.randomBytes(32);
  const message = Buffer.from('the serialized message');
  const context = Buffer.from('some-context');

  const tf1 = computeTF(nf, message);
  const tf2 = computeTF(nf, message);
  assert.equal(tf1.length, 32);
  assert.ok(tf1.equals(tf2), 'same inputs -> same TF');

  // Independent oracle: plain node:crypto HMAC-SHA256.
  const expectedTF = crypto.createHmac('sha256', nf).update(message).digest();
  assert.ok(tf1.equals(expectedTF), 'TF matches HMAC-SHA256(NF, M)');

  // Different message -> different TF; different key -> different TF.
  assert.ok(!computeTF(nf, Buffer.from('a different message')).equals(tf1));
  assert.ok(!computeTF(crypto.randomBytes(32), message).equals(tf1));

  const rf1 = computeRF(kf, tf1, context);
  const rf2 = computeRF(kf, tf1, context);
  assert.equal(rf1.length, 32);
  assert.ok(rf1.equals(rf2), 'same inputs -> same RF');
  const expectedRF = crypto
    .createHmac('sha256', kf)
    .update(tf1)
    .update(context)
    .digest();
  assert.ok(rf1.equals(expectedRF), 'RF matches HMAC-SHA256(KF, TF || context)');

  // RF depends on TF, on KF, and on the context.
  assert.ok(!computeRF(kf, computeTF(nf, Buffer.from('other')), context).equals(rf1));
  assert.ok(!computeRF(crypto.randomBytes(32), tf1, context).equals(rf1));
  assert.ok(!computeRF(kf, tf1, Buffer.from('other-context')).equals(rf1));
  // Empty context is allowed and differs from a non-empty one.
  const rfEmpty = computeRF(kf, tf1, Buffer.alloc(0));
  assert.ok(!rfEmpty.equals(rf1));
  assert.ok(
    rfEmpty.equals(crypto.createHmac('sha256', kf).update(tf1).digest()),
  );

  // Keys must be exactly 32 bytes (NF is a random 256-bit nonce).
  assert.throws(() => computeTF(Buffer.alloc(16), message), /exactly 32 bytes/);
  assert.throws(() => computeTF('not-a-buffer-of-32', message), /exactly 32 bytes/);
  assert.throws(() => computeRF(Buffer.alloc(31), tf1, context), /exactly 32 bytes/);
  assert.throws(() => computeRF(kf, Buffer.alloc(16), context), /exactly 32 bytes/);
});

test('prekey-bundle encode/decode round-trip and rejection of bad bundles', async () => {
  const bob = new Party('bob', 2);
  await bob.generatePreKeys(3);
  const bundle = bob.buildPreKeyBundle();

  const json = encodePreKeyBundle(bundle);
  assert.equal(typeof json, 'string');
  const decoded = decodePreKeyBundle(json);
  assert.deepEqual(decoded, bundle);
  assert.deepEqual(decodePreKeyBundle(bundle), bundle);

  // The decoded bundle still works: a fresh party can start a session from it.
  const alice = new Party('alice', 1);
  const aliceToBob = await alice.startSessionFromBundle(decodePreKeyBundle(json), 'bob', 2);
  const bobToAlice = bob.sessionWith('alice', 1);
  assert.equal(
    (await bobToAlice.decrypt(await aliceToBob.encrypt('bundle round-trip'))).toString('utf8'),
    'bundle round-trip',
  );

  // Bad bundles are rejected, not silently passed through.
  assert.throws(() => decodePreKeyBundle({ ...bundle, identityKey: '!!!' }), /base64/);
  assert.throws(() => decodePreKeyBundle({ ...bundle, deviceId: 0 }), /deviceId/);
  assert.throws(() => decodePreKeyBundle({ ...bundle, registrationId: 'x' }), /registrationId/);
  assert.throws(
    () => decodePreKeyBundle({ ...bundle, preKeyId: 1, preKey: null }),
    /preKeyId and preKey/,
  );
  assert.throws(() => decodePreKeyBundle('not json'), /JSON/);
  assert.throws(() => decodePreKeyBundle(null), /bundle/);
});

test('full local flow: bundle exchange, encrypt -> envelope -> de-envelope -> decrypt', async () => {
  const alice = new Party('alice', 1);
  const bob = new Party('bob', 2);
  await bob.generatePreKeys(10);

  // Bundle travels as JSON (encode/decode helpers), session starts from it.
  const bundleJson = encodePreKeyBundle(bob.buildPreKeyBundle());
  const aliceToBob = await alice.startSessionFromBundle(
    decodePreKeyBundle(bundleJson),
    'bob',
    2,
  );
  const bobToAlice = bob.sessionWith('alice', 1);

  // Alice -> Bob, first message (PreKey), wrapped in the local envelope.
  const first = await aliceToBob.encrypt('hello via envelope');
  assert.equal(first.type, 'prekey');
  const envelopeJson = encodeEnvelopeString({
    senderName: 'alice',
    senderDeviceId: 1,
    recipientName: 'bob',
    recipientDeviceId: 2,
    threadId: 'thread-123',
    type: first.type,
    bytes: first.bytes,
  });
  const received = decodeEnvelopeString(envelopeJson);
  assert.equal(received.type, 'prekey');
  assert.equal(
    (await bobToAlice.decrypt({ type: received.type, bytes: received.bytes })).toString('utf8'),
    'hello via envelope',
  );

  // Bob -> Alice reply (Whisper), also enveloped.
  const reply = await bobToAlice.encrypt('reply via envelope');
  assert.equal(reply.type, 'whisper');
  const replyEnvelope = encodeEnvelope({
    senderName: 'bob',
    senderDeviceId: 2,
    recipientName: 'alice',
    recipientDeviceId: 1,
    threadId: 'thread-123',
    type: reply.type,
    bytes: reply.bytes,
  });
  const replyReceived = decodeEnvelope(replyEnvelope);
  assert.equal(
    (await aliceToBob.decrypt({ type: replyReceived.type, bytes: replyReceived.bytes })).toString(
      'utf8',
    ),
    'reply via envelope',
  );

  // A second Alice message is now Whisper too, and still round-trips.
  const second = await aliceToBob.encrypt('second via envelope');
  assert.equal(second.type, 'whisper');
  const secondReceived = decodeEnvelope(
    encodeEnvelope({
      senderName: 'alice',
      senderDeviceId: 1,
      recipientName: 'bob',
      recipientDeviceId: 2,
      threadId: 'thread-123',
      type: second.type,
      bytes: second.bytes,
    }),
  );
  assert.equal(
    (await bobToAlice.decrypt(secondReceived)).toString('utf8'),
    'second via envelope',
  );
});
