'use strict';

/**
 * tests/store.test.js — file-based persistent device stores.
 *
 * Run:  node --test tests/store.test.js     (or: npm test)
 *
 * Covers: save/load round-trip of a Party (identity + prekeys + a live
 * session survive disk and still decrypt), file/directory permissions
 * (0600 / 0700), and missing/corrupt store errors.
 *
 * SECURITY NOTE: the test device directories contain real (test-only)
 * private keys in PLAINTEXT JSON — that is the documented limitation of
 * this store (see src/store.js). Tests create them under the OS temp
 * dir and delete them in `t.after()`. Never point saveParty() at a
 * real directory you care about, and never commit a device directory.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Party } = require('../src/signal');
const { saveParty, loadParty, FILES } = require('../src/store');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-e2ee-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

test('store round-trip: identity + prekeys + a live session survive disk and still decrypt', async (t) => {
  const dir = tempDir(t);
  const aliceDir = path.join(dir, 'alice');
  const bobDir = path.join(dir, 'bob');

  const alice = new Party('alice', 1);
  const bob = new Party('bob', 2);
  await bob.generatePreKeys(10);
  await alice.generatePreKeys(10);

  // Establish a live session both ways before saving.
  const aliceToBob = await alice.startSessionFromBundle(bob.buildPreKeyBundle(), 'bob', 2);
  const bobToAlice = bob.sessionWith('alice', 1);
  assert.equal(
    (await bobToAlice.decrypt(await aliceToBob.encrypt('before save'))).toString('utf8'),
    'before save',
  );
  assert.equal(
    (await aliceToBob.decrypt(await bobToAlice.encrypt('reply before save'))).toString('utf8'),
    'reply before save',
  );

  saveParty(aliceDir, alice);
  saveParty(bobDir, bob);

  const alice2 = loadParty(aliceDir);
  const bob2 = loadParty(bobDir);

  // Identity and registration id are identical.
  assert.equal(alice2.name, 'alice');
  assert.equal(alice2.deviceId, 1);
  assert.equal(alice2.registrationId, alice.registrationId);
  assert.ok(
    Buffer.from(alice2.identityKeyPair.publicKey.serialize()).equals(
      Buffer.from(alice.identityKeyPair.publicKey.serialize()),
    ),
    'identity public key survives',
  );
  assert.ok(
    Buffer.from(alice2.identityKeyPair.privateKey.serialize()).equals(
      Buffer.from(alice.identityKeyPair.privateKey.serialize()),
    ),
    'identity private key survives',
  );
  assert.equal(bob2.registrationId, bob.registrationId);
  // Prekeys survived: a fresh bundle can still be built from the loaded party.
  const freshBundle = bob2.buildPreKeyBundle();
  assert.equal(freshBundle.deviceId, 2);
  assert.ok(freshBundle.identityKey.length > 0);

  // The LIVE session survived: continue the same conversation without
  // re-establishing it. This is the point of the store — the Double
  // Ratchet state (chain keys, counters) is in the saved SessionRecord.
  const aliceToBob2 = alice2.sessionWith('bob', 2);
  const bobToAlice2 = bob2.sessionWith('alice', 1);
  assert.equal(
    (await bobToAlice2.decrypt(await aliceToBob2.encrypt('after reload'))).toString('utf8'),
    'after reload',
  );
  assert.equal(
    (await aliceToBob2.decrypt(await bobToAlice2.encrypt('reply after reload'))).toString('utf8'),
    'reply after reload',
  );
  // And a third message each way, to prove the ratchet kept advancing.
  assert.equal(
    (await bobToAlice2.decrypt(await aliceToBob2.encrypt('third after reload'))).toString('utf8'),
    'third after reload',
  );
});

test('store files are created 0600 and the directory 0700', async (t) => {
  const dir = tempDir(t);
  const deviceDir = path.join(dir, 'device');
  const party = new Party('alice', 1);
  await party.generatePreKeys(3);
  saveParty(deviceDir, party);

  assert.equal(modeOf(deviceDir), 0o700, 'device directory is 0700');
  for (const file of FILES) {
    const filePath = path.join(deviceDir, file);
    assert.ok(fs.existsSync(filePath), `${file} exists`);
    assert.equal(modeOf(filePath), 0o600, `${file} is 0600`);
  }
});

test('store round-trip works for a party with no prekeys yet (identity only)', async (t) => {
  const dir = tempDir(t);
  const deviceDir = path.join(dir, 'device');
  const party = new Party('carol', 3);
  saveParty(deviceDir, party);

  const loaded = loadParty(deviceDir);
  assert.equal(loaded.name, 'carol');
  assert.equal(loaded.deviceId, 3);
  assert.equal(loaded.registrationId, party.registrationId);
  assert.ok(
    Buffer.from(loaded.identityKeyPair.publicKey.serialize()).equals(
      Buffer.from(party.identityKeyPair.publicKey.serialize()),
    ),
  );
  // Prekeys were never generated, so building a bundle still throws
  // the same clear error as before the save.
  assert.throws(() => loaded.buildPreKeyBundle(), /generatePreKeys/);
  // Generating prekeys after load works normally.
  await loaded.generatePreKeys(2);
  assert.ok(loaded.buildPreKeyBundle().identityKey.length > 0);
});

test('loadParty throws a clear error for a missing directory', () => {
  assert.throws(
    () => loadParty(path.join(os.tmpdir(), 'signal-e2ee-no-such-dir-xyz')),
    /device directory not found/,
  );
});

test('loadParty throws a clear error for a corrupt store file', async (t) => {
  const dir = tempDir(t);
  const deviceDir = path.join(dir, 'device');
  const party = new Party('alice', 1);
  await party.generatePreKeys(2);
  saveParty(deviceDir, party);

  fs.writeFileSync(path.join(deviceDir, 'identity.json'), '{ not json');
  assert.throws(() => loadParty(deviceDir), /corrupt JSON in identity\.json/);

  // A truncated base64 identity also fails (not silently accepted).
  fs.writeFileSync(
    path.join(deviceDir, 'identity.json'),
    JSON.stringify({ identityKeyPair: 'AAAA' }),
  );
  assert.throws(() => loadParty(deviceDir));
});

test('loadParty throws for an unsupported store version', async (t) => {
  const dir = tempDir(t);
  const deviceDir = path.join(dir, 'device');
  const party = new Party('alice', 1);
  saveParty(deviceDir, party);

  const metaPath = path.join(deviceDir, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  meta.version = 999;
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  assert.throws(() => loadParty(deviceDir), /unsupported device-store version 999/);
});

test('re-saving overwrites the previous save (sessions stay current)', async (t) => {
  const dir = tempDir(t);
  const deviceDir = path.join(dir, 'device');
  const alice = new Party('alice', 1);
  const bob = new Party('bob', 2);
  await bob.generatePreKeys(5);
  const aliceToBob = await alice.startSessionFromBundle(bob.buildPreKeyBundle(), 'bob', 2);
  const bobToAlice = bob.sessionWith('alice', 1);
  await bobToAlice.decrypt(await aliceToBob.encrypt('one'));
  await aliceToBob.decrypt(await bobToAlice.encrypt('two'));

  saveParty(deviceDir, alice);
  // Advance the session further, then save again.
  await bobToAlice.decrypt(await aliceToBob.encrypt('three'));
  saveParty(deviceDir, alice);

  const loaded = loadParty(deviceDir);
  const loadedToBob = loaded.sessionWith('bob', 2);
  // The re-saved (newer) session state decrypts the next message.
  assert.equal(
    (await bobToAlice.decrypt(await loadedToBob.encrypt('four after re-save'))).toString('utf8'),
    'four after re-save',
  );
});
