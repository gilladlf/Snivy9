'use strict';

/**
 * store.js — File-based persistent stores for a Signal device.
 *
 * Persists one Party (see src/signal.js) to a directory of JSON files so
 * its identity, prekeys, known remote identities, and live Double Ratchet
 * sessions survive a process restart and can keep decrypting afterwards.
 *
 * ⚠️  SECURITY WARNING — READ THIS FIRST
 * ---------------------------------------
 * The files written here contain PRIVATE KEY MATERIAL (the identity private
 * key, signed/Kyber/one-time prekey private keys, and session state from
 * which message keys are derived). They are PLAINTEXT JSON — there is NO
 * encryption at rest in this version. That is a deliberate, documented
 * limitation of this local/testing store, not a feature.
 *
 *   - NEVER commit a device directory to git, never share it, never paste
 *     it into chat, and never upload it to Drive / a repo / a server.
 *   - Keep it on a disk only you control, and delete it when done testing.
 *   - A real client MUST encrypt these files at rest (e.g. with a key
 *     derived from a user passphrase / OS keychain) before shipping this.
 *   - This store holds only locally-generated test keys. It never reads,
 *     writes, or touches any real Facebook credential, cookie, session
 *     file, or browser profile.
 *
 * Files are created with mode 0600 and the directory with mode 0700
 * (owner-only). That is a permission floor, not encryption: anyone who
 * can read the files as your OS user can read the keys.
 *
 * Layout (all JSON, base64 for binary fields):
 *   meta.json               { version, name, deviceId, registrationId,
 *                             nextOneTimePreKey, savedAt }
 *   identity.json           { identityKeyPair: base64 }
 *   signed-prekey.json      { id, record: base64 } | null
 *   kyber-prekey.json       { id, record: base64 } | null
 *   one-time-prekeys.json   [ { id, record: base64 } ]   (bundle hand-out list)
 *   prekey-store.json       [ { id, record: base64 } ]   (unconsumed store records)
 *   sessions.json           [ { address: "name.deviceId", record: base64 } ]
 *   identities.json         [ { address: "name.deviceId", publicKey: base64 } ]
 *
 * Why two one-time-prekey lists? Party keeps both: `_oneTimePreKeys`
 * (the ordered list buildPreKeyBundle() hands out from) and the
 * preKeyStore (the records libsignal can still consume on decrypt —
 * a consumed one-time prekey is removed from the store but stays in
 * the hand-out list). Saving both preserves the Party's exact behaviour
 * across a restart instead of silently changing it.
 *
 * API
 * ---
 *   saveParty(dir, party)   -> writes the device directory (sync)
 *   loadParty(dir)          -> Party (sync; throws if dir/files are missing
 *                              or corrupt)
 *   STORE_VERSION           -> 1
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  IdentityKeyPair,
  PublicKey,
  PreKeyRecord,
  SignedPreKeyRecord,
  KyberPreKeyRecord,
  SessionRecord,
  ProtocolAddress,
} = require('@signalapp/libsignal-client');
const { Party } = require('./signal');

const STORE_VERSION = 1;

const FILES = [
  'meta.json',
  'identity.json',
  'signed-prekey.json',
  'kyber-prekey.json',
  'one-time-prekeys.json',
  'prekey-store.json',
  'sessions.json',
  'identities.json',
];

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const fromB64 = (s, field) => {
  if (typeof s !== 'string' || s.length === 0) {
    throw new Error(`store: invalid base64 for field ${field}`);
  }
  const buf = Buffer.from(s, 'base64');
  // Strict check: re-encoding must reproduce the input (catches
  // truncated / mistyped base64 that Buffer.from would silently accept).
  if (buf.toString('base64') !== s.replace(/\s+/g, '')) {
    throw new Error(`store: invalid base64 for field ${field}`);
  }
  return buf;
};

/** Create (or tighten) a directory to owner-only access. */
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

/** Write a JSON file with mode 0600 (chmod afterwards too, in case it existed). */
function writeJsonFile(filePath, value) {
  const data = JSON.stringify(value, null, 2);
  fs.writeFileSync(filePath, data, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function readJsonFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`store: missing file ${path.basename(filePath)} in device directory`);
    }
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`store: corrupt JSON in ${path.basename(filePath)}: ${err.message}`);
  }
}

/** "alice.1" -> ProtocolAddress; split on the LAST dot (names may contain dots). */
function parseAddress(addressString) {
  if (typeof addressString !== 'string') {
    throw new Error(`store: session/identity address must be a string, got ${typeof addressString}`);
  }
  const dot = addressString.lastIndexOf('.');
  if (dot <= 0 || dot === addressString.length - 1) {
    throw new Error(`store: malformed address ${JSON.stringify(addressString)} (expected "name.deviceId")`);
  }
  const name = addressString.slice(0, dot);
  const deviceId = Number(addressString.slice(dot + 1));
  if (!Number.isInteger(deviceId) || deviceId < 1 || deviceId > 127) {
    throw new Error(`store: malformed device id in address ${JSON.stringify(addressString)}`);
  }
  return ProtocolAddress.new(name, deviceId);
}

/**
 * Save a Party's identity, prekeys, known identities, and sessions to
 * a device directory. Overwrites any previous save in that directory.
 * Creates the directory with mode 0700 and every file with mode 0600.
 *
 * @param {string} dir device directory path
 * @param {Party} party the party to persist (from src/signal.js)
 */
function saveParty(dir, party) {
  if (!party || typeof party !== 'object' || !party.identityKeyPair) {
    throw new Error('store: saveParty requires a Party (from src/signal.js)');
  }
  ensureDir(dir);

  writeJsonFile(path.join(dir, 'meta.json'), {
    version: STORE_VERSION,
    format: 'signal-e2ee-device-store/1',
    name: party.name,
    deviceId: party.deviceId,
    registrationId: party.registrationId,
    nextOneTimePreKey: party._nextOneTimePreKey ?? 0,
    savedAt: new Date().toISOString(),
  });

  writeJsonFile(path.join(dir, 'identity.json'), {
    identityKeyPair: b64(party.identityKeyPair.serialize()),
  });

  writeJsonFile(
    path.join(dir, 'signed-prekey.json'),
    party._signedPreKey
      ? { id: party._signedPreKey.id(), record: b64(party._signedPreKey.serialize()) }
      : null,
  );

  writeJsonFile(
    path.join(dir, 'kyber-prekey.json'),
    party._kyberPreKey
      ? { id: party._kyberPreKey.id(), record: b64(party._kyberPreKey.serialize()) }
      : null,
  );

  writeJsonFile(
    path.join(dir, 'one-time-prekeys.json'),
    (party._oneTimePreKeys || []).map((record) => ({
      id: record.id(),
      record: b64(record.serialize()),
    })),
  );

  writeJsonFile(
    path.join(dir, 'prekey-store.json'),
    [...(party.preKeyStore?.records?.values() || [])].map((record) => ({
      id: record.id(),
      record: b64(record.serialize()),
    })),
  );

  writeJsonFile(
    path.join(dir, 'sessions.json'),
    [...(party.sessionStore?.sessions?.entries() || [])].map(([address, record]) => ({
      address,
      record: b64(record.serialize()),
    })),
  );

  writeJsonFile(
    path.join(dir, 'identities.json'),
    [...(party.identityStore?.knownIdentities?.entries() || [])].map(([address, publicKey]) => ({
      address,
      publicKey: b64(publicKey.serialize()),
    })),
  );

  return dir;
}

/**
 * Load a Party from a device directory written by saveParty().
 * The returned Party has the same identity, registration id, prekeys,
 * known identities, and live sessions as the saved one, so an
 * established session keeps decrypting after a restart.
 *
 * @param {string} dir device directory path
 * @returns {Party}
 * @throws if the directory or any file is missing, the version is
 *         unsupported, or any record fails to deserialize.
 */
function loadParty(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`store: device directory not found: ${dir}`);
  }

  const meta = readJsonFile(path.join(dir, 'meta.json'));
  if (meta.version !== STORE_VERSION) {
    throw new Error(
      `store: unsupported device-store version ${JSON.stringify(meta.version)} (expected ${STORE_VERSION})`,
    );
  }
  if (typeof meta.name !== 'string' || !meta.name) {
    throw new Error('store: meta.json has no valid party name');
  }
  if (!Number.isInteger(meta.deviceId) || meta.deviceId < 1 || meta.deviceId > 127) {
    throw new Error('store: meta.json has no valid deviceId');
  }
  if (!Number.isInteger(meta.registrationId)) {
    throw new Error('store: meta.json has no valid registrationId');
  }

  const identityDoc = readJsonFile(path.join(dir, 'identity.json'));
  const identityKeyPair = IdentityKeyPair.deserialize(
    fromB64(identityDoc.identityKeyPair, 'identityKeyPair'),
  );

  // Build a fresh Party, then replace everything it generated with the
  // saved material. (Party's constructor always generates a fresh
  // identity; there is no "empty Party" constructor in signal.js, and
  // its public API is intentionally left untouched.)
  const party = new Party(meta.name, meta.deviceId);
  party.identityKeyPair = identityKeyPair;
  party.registrationId = meta.registrationId;
  party.identityStore.identityKeyPair = identityKeyPair;
  party.identityStore.registrationId = meta.registrationId;

  const signedDoc = readJsonFile(path.join(dir, 'signed-prekey.json'));
  if (signedDoc !== null) {
    const record = SignedPreKeyRecord.deserialize(fromB64(signedDoc.record, 'signedPreKey'));
    party._signedPreKey = record;
    party.signedPreKeyStore.records.set(record.id(), record);
  }

  const kyberDoc = readJsonFile(path.join(dir, 'kyber-prekey.json'));
  if (kyberDoc !== null) {
    const record = KyberPreKeyRecord.deserialize(fromB64(kyberDoc.record, 'kyberPreKey'));
    party._kyberPreKey = record;
    party.kyberPreKeyStore.records.set(record.id(), record);
  }

  const oneTimeDocs = readJsonFile(path.join(dir, 'one-time-prekeys.json'));
  if (!Array.isArray(oneTimeDocs)) {
    throw new Error('store: one-time-prekeys.json must be an array');
  }
  party._oneTimePreKeys = oneTimeDocs.map((doc) =>
    PreKeyRecord.deserialize(fromB64(doc.record, 'oneTimePreKey')),
  );
  party._nextOneTimePreKey = meta.nextOneTimePreKey ?? 0;

  const storeDocs = readJsonFile(path.join(dir, 'prekey-store.json'));
  if (!Array.isArray(storeDocs)) {
    throw new Error('store: prekey-store.json must be an array');
  }
  for (const doc of storeDocs) {
    const record = PreKeyRecord.deserialize(fromB64(doc.record, 'preKeyStore'));
    party.preKeyStore.records.set(record.id(), record);
  }

  const sessionDocs = readJsonFile(path.join(dir, 'sessions.json'));
  if (!Array.isArray(sessionDocs)) {
    throw new Error('store: sessions.json must be an array');
  }
  for (const doc of sessionDocs) {
    const record = SessionRecord.deserialize(fromB64(doc.record, 'session'));
    party.sessionStore.sessions.set(doc.address, record);
  }

  const identityDocs = readJsonFile(path.join(dir, 'identities.json'));
  if (!Array.isArray(identityDocs)) {
    throw new Error('store: identities.json must be an array');
  }
  for (const doc of identityDocs) {
    const publicKey = PublicKey.deserialize(fromB64(doc.publicKey, 'identity'));
    party.identityStore.knownIdentities.set(doc.address, publicKey);
  }

  // Keep the address in sync with the restored name/deviceId.
  party.address = ProtocolAddress.new(meta.name, meta.deviceId);

  return party;
}

module.exports = {
  STORE_VERSION,
  FILES,
  saveParty,
  loadParty,
  // Exported for tests / advanced use.
  parseAddress,
};
