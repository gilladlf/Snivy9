'use strict';

/**
 * tests/signal.test.js — round-trip tests for the core Signal primitives.
 *
 * Run:  node --test tests/signal.test.js     (or: npm test)
 *
 * The scenario mirrors two Messenger users (Alice and Bob) establishing
 * an E2EE session from a prekey bundle and exchanging messages. No
 * network, no Facebook — both parties are in-memory in this process.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateIdentity,
  generatePreKeys,
  Party,
} = require('../src/signal');

test('generateIdentity returns a key pair with public + private keys', () => {
  const identity = generateIdentity();
  assert.ok(identity.publicKey, 'has a public key');
  assert.ok(identity.privateKey, 'has a private key');
  // Serialized forms are non-empty and distinct.
  const pub = Buffer.from(identity.publicKey.serialize());
  const priv = Buffer.from(identity.privateKey.serialize());
  assert.ok(pub.length > 0);
  assert.ok(priv.length > 0);
  assert.notDeepEqual(pub, priv);
  // Two identities are different.
  assert.notDeepEqual(
    Buffer.from(generateIdentity().publicKey.serialize()),
    pub,
  );
});

test('generatePreKeys returns one signed prekey, one Kyber prekey, N one-time prekeys', () => {
  const identity = generateIdentity();
  const { signedPreKey, kyberPreKey, oneTimePreKeys } = generatePreKeys(
    identity,
    5,
  );
  assert.equal(oneTimePreKeys.length, 5);
  assert.equal(signedPreKey.id(), 1);
  assert.equal(kyberPreKey.id(), 1);
  // The signed prekey signature verifies against the identity key.
  assert.equal(
    identity.publicKey.verify(
      signedPreKey.publicKey().serialize(),
      signedPreKey.signature(),
    ),
    true,
  );
  // Same for the Kyber prekey signature.
  assert.equal(
    identity.publicKey.verify(
      kyberPreKey.publicKey().serialize(),
      kyberPreKey.signature(),
    ),
    true,
  );
  // One-time prekey ids are sequential.
  assert.deepEqual(
    oneTimePreKeys.map((r) => r.id()),
    [1, 2, 3, 4, 5],
  );
});

test('full round-trip: Alice -> Bob (prekey) then Bob -> Alice, 3 messages each way', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(10);

  // Bob publishes a bundle; Alice starts a session from it (X3DH).
  const bundle = bob.buildPreKeyBundle();
  const aliceToBob = await alice.startSessionFromBundle(bundle, 'bob');

  // Message 1 (Alice -> Bob): must be a PreKey message, Bob decrypts it.
  const first = await aliceToBob.encrypt('hello bob, this is alice');
  assert.equal(first.type, 'prekey', 'first message is a PreKey message');
  const bobToAlice = bob.sessionWith('alice');
  const decryptedFirst = await bobToAlice.decrypt(first);
  assert.equal(decryptedFirst.toString('utf8'), 'hello bob, this is alice');

  // After the first message, both sides have sessions: the rest are
  // Whisper messages and each one advances the Double Ratchet.
  // Note: the initiator keeps sending PreKey messages until it receives
  // a reply (its session is not confirmed yet), so Bob replies first.
  const firstReply = await bobToAlice.encrypt('hi alice, bob here');
  assert.equal(firstReply.type, 'whisper', 'bob reply is Whisper');
  assert.equal(
    (await aliceToBob.decrypt(firstReply)).toString('utf8'),
    'hi alice, bob here',
  );

  const aliceMessages = [
    'second message from alice',
    'third message from alice',
    'fourth message from alice',
  ];
  const bobMessages = [
    'second reply from bob',
    'third reply from bob',
    'fourth reply from bob',
  ];
  for (let i = 0; i < 3; i++) {
    const toBob = await aliceToBob.encrypt(aliceMessages[i]);
    assert.equal(toBob.type, 'whisper', `alice msg ${i + 2} is Whisper`);
    assert.equal(
      (await bobToAlice.decrypt(toBob)).toString('utf8'),
      aliceMessages[i],
    );

    const toAlice = await bobToAlice.encrypt(bobMessages[i]);
    assert.equal(toAlice.type, 'whisper', `bob msg ${i + 2} is Whisper`);
    assert.equal(
      (await aliceToBob.decrypt(toAlice)).toString('utf8'),
      bobMessages[i],
    );
  }
});

test('initiator sending twice before any reply: both are PreKey messages and both decrypt', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(3);
  const aliceToBob = await alice.startSessionFromBundle(
    bob.buildPreKeyBundle(),
    'bob',
  );
  const bobToAlice = bob.sessionWith('alice');

  const first = await aliceToBob.encrypt('first before reply');
  const second = await aliceToBob.encrypt('second before reply');
  assert.equal(first.type, 'prekey');
  assert.equal(second.type, 'prekey');
  assert.equal(
    (await bobToAlice.decrypt(first)).toString('utf8'),
    'first before reply',
  );
  assert.equal(
    (await bobToAlice.decrypt(second)).toString('utf8'),
    'second before reply',
  );
});

test('bundle survives a JSON round-trip (as it would over a network)', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(3);

  // Simulate sending the bundle over a wire: JSON in, JSON out.
  const sent = JSON.stringify(bob.buildPreKeyBundle());
  const received = JSON.parse(sent);

  const aliceToBob = await alice.startSessionFromBundle(received, 'bob');
  const bobToAlice = bob.sessionWith('alice');
  const ciphertext = await aliceToBob.encrypt('over the wire');
  assert.equal(
    (await bobToAlice.decrypt(ciphertext)).toString('utf8'),
    'over the wire',
  );
  const reply = await bobToAlice.encrypt('wire reply');
  assert.equal(
    (await aliceToBob.decrypt(reply)).toString('utf8'),
    'wire reply',
  );
});

test('decrypt accepts raw bytes (type sniffed from the message)', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(3);
  const aliceToBob = await alice.startSessionFromBundle(
    bob.buildPreKeyBundle(),
    'bob',
  );
  const bobToAlice = bob.sessionWith('alice');

  // First message as raw bytes (PreKey).
  const first = await aliceToBob.encrypt('raw bytes first');
  assert.equal(
    (await bobToAlice.decrypt(first.bytes)).toString('utf8'),
    'raw bytes first',
  );
  // Later message as raw bytes (Whisper).
  const second = await aliceToBob.encrypt('raw bytes second');
  assert.equal(
    (await bobToAlice.decrypt(second.bytes)).toString('utf8'),
    'raw bytes second',
  );
  // Reply as raw bytes.
  const reply = await bobToAlice.encrypt('raw reply');
  assert.equal(
    (await aliceToBob.decrypt(reply.bytes)).toString('utf8'),
    'raw reply',
  );
});

test('bundle still works when one-time prekeys are exhausted (signed prekey only)', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(1); // only one one-time prekey

  // First bundle consumes the only one-time prekey.
  const bundle1 = bob.buildPreKeyBundle();
  assert.equal(bundle1.preKeyId, 1);

  // Second bundle has no one-time prekey left.
  const bundle2 = bob.buildPreKeyBundle();
  assert.equal(bundle2.preKeyId, null);
  assert.equal(bundle2.preKey, null);

  const aliceToBob = await alice.startSessionFromBundle(bundle2, 'bob');
  const bobToAlice = bob.sessionWith('alice');
  const ciphertext = await aliceToBob.encrypt('no one-time prekey');
  assert.equal(
    (await bobToAlice.decrypt(ciphertext)).toString('utf8'),
    'no one-time prekey',
  );
});

test('tampered ciphertext fails to decrypt', async () => {
  const alice = new Party('alice');
  const bob = new Party('bob');
  await bob.generatePreKeys(3);
  const aliceToBob = await alice.startSessionFromBundle(
    bob.buildPreKeyBundle(),
    'bob',
  );
  const bobToAlice = bob.sessionWith('alice');
  const ciphertext = await aliceToBob.encrypt('do not touch');
  // Flip a byte deep inside the ciphertext body.
  const tampered = {
    type: ciphertext.type,
    bytes: Buffer.from(ciphertext.bytes),
  };
  tampered.bytes[tampered.bytes.length - 1] ^= 0xff;
  await assert.rejects(() => bobToAlice.decrypt(tampered));
});

test('buildPreKeyBundle before generatePreKeys throws a clear error', async () => {
  const bob = new Party('bob');
  assert.throws(() => bob.buildPreKeyBundle(), /generatePreKeys/);
});
