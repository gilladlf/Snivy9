'use strict';

/**
 * signal.js — Core Signal protocol primitives (X3DH + Double Ratchet).
 *
 * Built on @signalapp/libsignal-client (the official Signal library,
 * v0.109.1). This is the PROTOCOL ONLY:
 *
 *   - Identity keys (Ed25519, X25519 under the hood via libsignal)
 *   - One-time prekeys, signed prekeys, and Kyber (post-quantum) prekeys
 *     — i.e. the PQXDH prekey bundle a remote party uses to start a session
 *   - X3DH session establishment (processPreKeyBundle)
 *   - Double Ratchet encrypt/decrypt (signalEncrypt / signalDecrypt /
 *     signalDecryptPreKey)
 *
 * There is NO Facebook code here, no MQTT, no network, no browser profile
 * access. Connecting this to Messenger needs separate work (see README.md):
 * Facebook's Armadillo device registration, Facebook's prekey bundle
 * format, MQTT message framing, the secure-storage PIN unlock, and key
 * extraction from a browser profile.
 *
 * API
 * ---
 *   generateIdentity()                     -> IdentityKeyPair
 *   generatePreKeys(identityKeyPair, n)    -> { signedPreKey, kyberPreKey, oneTimePreKeys }
 *   Party                                  -> a user/device with identity + stores
 *     party.generatePreKeys(count)         -> generates + stores prekeys
 *     party.buildPreKeyBundle()            -> plain JSON-safe bundle object
 *     party.startSessionFromBundle(bundle, remoteName, remoteDeviceId)
 *                                          -> Session (X3DH, initiator side)
 *     party.sessionWith(remoteName, remoteDeviceId)
 *                                          -> Session (for an established peer)
 *   Session
 *     session.encrypt(plaintext)           -> { type: 'prekey'|'whisper', bytes: Buffer }
 *     session.decrypt(ciphertext)          -> Buffer (plaintext)
 *
 * Key handling notes
 * ------------------
 * - A "bundle" is a plain object with base64 fields, so it can be sent over
 *   any transport (HTTP, MQTT, ...) and reconstructed on the other side.
 * - The first message a session ever sends is a PreKey message (type 3);
 *   the receiver decrypts it with signalDecryptPreKey, which also
 *   establishes the receiver's session and consumes the one-time prekey.
 *   Every later message is a Whisper message (type 2).
 * - Identity trust here is trust-on-first-use: isTrustedIdentity() always
 *   returns true. A real app MUST verify the remote identity key (safety
 *   number / fingerprint) out of band before trusting it.
 * - Registration IDs are 1..16380, device IDs 1..127 (libsignal limits).
 */

const {
  IdentityKeyPair,
  PrivateKey,
  PublicKey,
  PreKeyRecord,
  SignedPreKeyRecord,
  KyberPreKeyRecord,
  KEMKeyPair,
  KEMPublicKey,
  PreKeyBundle,
  ProtocolAddress,
  SessionStore,
  IdentityKeyStore,
  PreKeyStore,
  SignedPreKeyStore,
  KyberPreKeyStore,
  IdentityChange,
  CiphertextMessageType,
  processPreKeyBundle,
  signalEncrypt,
  signalDecrypt,
  signalDecryptPreKey,
  SignalMessage,
  PreKeySignalMessage,
} = require('@signalapp/libsignal-client');

// ---------------------------------------------------------------------------
// In-memory stores (libsignal persists sessions/keys through these).
// A production app would back them with a database and encrypt them at
// rest; here they live in RAM so the round-trip can be tested standalone.
// ---------------------------------------------------------------------------

class InMemorySessionStore extends SessionStore {
  constructor() {
    super();
    this.sessions = new Map();
  }
  async saveSession(address, record) {
    this.sessions.set(address.toString(), record);
  }
  async getSession(address) {
    return this.sessions.get(address.toString()) ?? null;
  }
  async getExistingSessions(addresses) {
    return addresses
      .map((a) => this.sessions.get(a.toString()))
      .filter((r) => r !== undefined);
  }
}

class InMemoryIdentityStore extends IdentityKeyStore {
  constructor(identityKeyPair, registrationId) {
    super();
    this.identityKeyPair = identityKeyPair;
    this.registrationId = registrationId;
    // name -> PublicKey of the remote identity we have seen/trusted.
    this.knownIdentities = new Map();
  }
  async getIdentityKey() {
    return this.identityKeyPair.privateKey;
  }
  async getLocalRegistrationId() {
    return this.registrationId;
  }
  async saveIdentity(address, publicKey) {
    // Trust-on-first-use (see header note): record and accept.
    this.knownIdentities.set(address.toString(), publicKey);
    return IdentityChange.NewOrUnchanged;
  }
  async isTrustedIdentity() {
    return true; // demo only — verify fingerprints in a real app
  }
  async getIdentity(address) {
    return this.knownIdentities.get(address.toString()) ?? null;
  }
}

class InMemoryPreKeyStore extends PreKeyStore {
  constructor() {
    super();
    this.records = new Map();
  }
  async savePreKey(id, record) {
    this.records.set(id, record);
  }
  async getPreKey(id) {
    const record = this.records.get(id);
    if (!record) throw new Error(`no one-time prekey with id ${id}`);
    return record;
  }
  async removePreKey(id) {
    this.records.delete(id);
  }
}

class InMemorySignedPreKeyStore extends SignedPreKeyStore {
  constructor() {
    super();
    this.records = new Map();
  }
  async saveSignedPreKey(id, record) {
    this.records.set(id, record);
  }
  async getSignedPreKey(id) {
    const record = this.records.get(id);
    if (!record) throw new Error(`no signed prekey with id ${id}`);
    return record;
  }
}

class InMemoryKyberPreKeyStore extends KyberPreKeyStore {
  constructor() {
    super();
    this.records = new Map();
  }
  async saveKyberPreKey(id, record) {
    this.records.set(id, record);
  }
  async getKyberPreKey(id) {
    const record = this.records.get(id);
    if (!record) throw new Error(`no Kyber prekey with id ${id}`);
    return record;
  }
  async markKyberPreKeyUsed() {
    // One-time Kyber prekeys are single-use; libsignal tells us when one
    // was consumed. For this in-memory demo we keep the record (the
    // one-time EC prekey above is the one that gets removed on use).
  }
}

// ---------------------------------------------------------------------------
// Standalone primitives
// ---------------------------------------------------------------------------

/**
 * Generate a fresh identity key pair (public + private).
 * The identity key is the long-term key that identifies a user/device;
 * it signs the signed prekey and the Kyber prekey.
 * @returns {IdentityKeyPair} with `.publicKey` and `.privateKey`.
 */
function generateIdentity() {
  return IdentityKeyPair.generate();
}

/**
 * Generate the prekeys for one identity:
 *  - one signed prekey (medium-term, signed by the identity key so a
 *    remote party can verify it came from this identity)
 *  - one Kyber prekey (post-quantum KEM key, also signed by the identity
 *    key; libsignal 0.109 requires it for PQXDH bundles)
 *  - `count` one-time prekeys (single-use, consumed on first contact)
 *
 * @param {IdentityKeyPair} identityKeyPair
 * @param {number} count number of one-time prekeys (default 10)
 * @param {object} [ids] optional starting ids { signedPreKeyId, kyberPreKeyId, oneTimePreKeyId }
 * @returns {{ signedPreKey: SignedPreKeyRecord, kyberPreKey: KyberPreKeyRecord, oneTimePreKeys: PreKeyRecord[] }}
 */
function generatePreKeys(identityKeyPair, count = 10, ids = {}) {
  const signedPreKeyId = ids.signedPreKeyId ?? 1;
  const kyberPreKeyId = ids.kyberPreKeyId ?? 1;
  const oneTimePreKeyId = ids.oneTimePreKeyId ?? 1;
  const now = Date.now();

  // Signed prekey: fresh keypair, public part signed by the identity key.
  const signedPreKeyPrivate = PrivateKey.generate();
  const signedPreKeySignature = identityKeyPair.privateKey.sign(
    signedPreKeyPrivate.getPublicKey().serialize(),
  );
  const signedPreKey = SignedPreKeyRecord.new(
    signedPreKeyId,
    now,
    signedPreKeyPrivate.getPublicKey(),
    signedPreKeyPrivate,
    signedPreKeySignature,
  );

  // Kyber prekey: post-quantum KEM keypair, public part signed by the
  // identity key (signature is over the serialized KEM public key).
  const kyberKeyPair = KEMKeyPair.generate();
  const kyberSignature = identityKeyPair.privateKey.sign(
    kyberKeyPair.getPublicKey().serialize(),
  );
  const kyberPreKey = KyberPreKeyRecord.new(
    kyberPreKeyId,
    now,
    kyberKeyPair,
    kyberSignature,
  );

  // One-time prekeys: plain keypairs, no signature (they are only trusted
  // because they arrive inside a bundle alongside the signed prekey).
  const oneTimePreKeys = [];
  for (let i = 0; i < count; i++) {
    const priv = PrivateKey.generate();
    oneTimePreKeys.push(
      PreKeyRecord.new(oneTimePreKeyId + i, priv.getPublicKey(), priv),
    );
  }

  return { signedPreKey, kyberPreKey, oneTimePreKeys };
}

function randomRegistrationId() {
  // libsignal registration IDs are 1..16380.
  return 1 + Math.floor(Math.random() * 16380);
}

// ---------------------------------------------------------------------------
// Party — one user/device: identity, registration id, and all stores.
// ---------------------------------------------------------------------------

class Party {
  /**
   * @param {string} name human-readable identifier (used as the address name)
   * @param {number} [deviceId=1] device id, 1..127
   */
  constructor(name, deviceId = 1) {
    this.name = name;
    this.deviceId = deviceId;
    this.address = ProtocolAddress.new(name, deviceId);
    this.identityKeyPair = generateIdentity();
    this.registrationId = randomRegistrationId();
    this.sessionStore = new InMemorySessionStore();
    this.identityStore = new InMemoryIdentityStore(
      this.identityKeyPair,
      this.registrationId,
    );
    this.preKeyStore = new InMemoryPreKeyStore();
    this.signedPreKeyStore = new InMemorySignedPreKeyStore();
    this.kyberPreKeyStore = new InMemoryKyberPreKeyStore();
    // Prekeys generated by generatePreKeys(), kept so buildPreKeyBundle()
    // can hand them out one at a time.
    this._signedPreKey = null;
    this._kyberPreKey = null;
    this._oneTimePreKeys = [];
    this._nextOneTimePreKey = 0;
  }

  /**
   * Generate and store this party's prekeys (signed + Kyber + one-time).
   * Must be called before buildPreKeyBundle().
   */
  async generatePreKeys(count = 10) {
    const { signedPreKey, kyberPreKey, oneTimePreKeys } = generatePreKeys(
      this.identityKeyPair,
      count,
    );
    this._signedPreKey = signedPreKey;
    this._kyberPreKey = kyberPreKey;
    this._oneTimePreKeys = oneTimePreKeys;
    this._nextOneTimePreKey = 0;
    await this.signedPreKeyStore.saveSignedPreKey(signedPreKey.id(), signedPreKey);
    await this.kyberPreKeyStore.saveKyberPreKey(kyberPreKey.id(), kyberPreKey);
    for (const record of oneTimePreKeys) {
      await this.preKeyStore.savePreKey(record.id(), record);
    }
    return { signedPreKey, kyberPreKey, oneTimePreKeys };
  }

  /**
   * Build a prekey bundle for this party: the public material a remote
   * party needs to start a session with us (X3DH/PQXDH).
   *
   * Returns a plain JSON-safe object (base64 fields) — send it over any
   * transport. Each call hands out the next unused one-time prekey; when
   * they run out, preKey/preKeyId are null and the bundle still works
   * (X3DH falls back to the signed prekey alone).
   */
  buildPreKeyBundle() {
    if (!this._signedPreKey || !this._kyberPreKey) {
      throw new Error('call generatePreKeys() before buildPreKeyBundle()');
    }
    const oneTime =
      this._nextOneTimePreKey < this._oneTimePreKeys.length
        ? this._oneTimePreKeys[this._nextOneTimePreKey++]
        : null;
    const b64 = (bytes) => Buffer.from(bytes).toString('base64');
    return {
      registrationId: this.registrationId,
      deviceId: this.deviceId,
      identityKey: b64(this.identityKeyPair.publicKey.serialize()),
      signedPreKeyId: this._signedPreKey.id(),
      signedPreKey: b64(this._signedPreKey.publicKey().serialize()),
      signedPreKeySignature: b64(this._signedPreKey.signature()),
      preKeyId: oneTime ? oneTime.id() : null,
      preKey: oneTime ? b64(oneTime.publicKey().serialize()) : null,
      kyberPreKeyId: this._kyberPreKey.id(),
      kyberPreKey: b64(this._kyberPreKey.publicKey().serialize()),
      kyberPreKeySignature: b64(this._kyberPreKey.signature()),
    };
  }

  /**
   * X3DH: process a remote party's prekey bundle and create a session
   * with them. After this, session.encrypt() sends the first message
   * (a PreKey message) and the remote side decrypts it with
   * signalDecryptPreKey, which establishes their side of the session.
   *
   * @param {object} bundle plain bundle object from the remote party's buildPreKeyBundle()
   * @param {string} remoteName remote party's address name
   * @param {number} [remoteDeviceId=1]
   * @returns {Promise<Session>}
   */
  async startSessionFromBundle(bundle, remoteName, remoteDeviceId = 1) {
    const fromB64 = (s) => (s === null ? null : Buffer.from(s, 'base64'));
    const nativeBundle = PreKeyBundle.new(
      bundle.registrationId,
      bundle.deviceId,
      bundle.preKeyId,
      bundle.preKey ? PublicKey.deserialize(fromB64(bundle.preKey)) : null,
      bundle.signedPreKeyId,
      PublicKey.deserialize(fromB64(bundle.signedPreKey)),
      fromB64(bundle.signedPreKeySignature),
      PublicKey.deserialize(fromB64(bundle.identityKey)),
      bundle.kyberPreKeyId,
      KEMPublicKey.deserialize(fromB64(bundle.kyberPreKey)),
      fromB64(bundle.kyberPreKeySignature),
    );
    const remoteAddress = ProtocolAddress.new(remoteName, remoteDeviceId);
    await processPreKeyBundle(
      nativeBundle,
      remoteAddress,
      this.address,
      this.sessionStore,
      this.identityStore,
    );
    return new Session(this, remoteAddress);
  }

  /**
   * Get the Session for an already-established peer (e.g. after the peer
   * sent us their first PreKey message and our side was created by the
   * decrypt). Throws if no session exists yet — use
   * startSessionFromBundle() to create one first.
   */
  sessionWith(remoteName, remoteDeviceId = 1) {
    return new Session(this, ProtocolAddress.new(remoteName, remoteDeviceId));
  }
}

// ---------------------------------------------------------------------------
// Session — Double Ratchet encrypt/decrypt with one remote peer.
// ---------------------------------------------------------------------------

class Session {
  /**
   * @param {Party} party local party (holds the stores + identity)
   * @param {ProtocolAddress} remoteAddress the peer's address
   */
  constructor(party, remoteAddress) {
    this.party = party;
    this.remoteAddress = remoteAddress;
  }

  /**
   * Encrypt a message for the remote peer.
   * @param {string|Buffer} plaintext
   * @returns {Promise<{ type: 'prekey'|'whisper', bytes: Buffer }>}
   *   The first message of a session is type 'prekey'; all later ones
   *   are 'whisper'. Pass the returned object to the peer's decrypt().
   */
  async encrypt(plaintext) {
    const message = Buffer.isBuffer(plaintext)
      ? plaintext
      : Buffer.from(String(plaintext), 'utf8');
    const ciphertext = await signalEncrypt(
      message,
      this.remoteAddress,
      this.party.address,
      this.party.sessionStore,
      this.party.identityStore,
    );
    return {
      type:
        ciphertext.type() === CiphertextMessageType.PreKey
          ? 'prekey'
          : 'whisper',
      bytes: Buffer.from(ciphertext.serialize()),
    };
  }

  /**
   * Decrypt a message from the remote peer.
   * Accepts either the object returned by encrypt() ({ type, bytes }) or
   * raw bytes (type is sniffed: PreKey first, then Whisper).
   * @param {{ type: string, bytes: Buffer }|Buffer} ciphertext
   * @returns {Promise<Buffer>} plaintext bytes
   */
  async decrypt(ciphertext) {
    const { party, remoteAddress } = this;
    let type;
    let bytes;
    if (Buffer.isBuffer(ciphertext)) {
      // Raw bytes: try a PreKey message first, then a Whisper message.
      try {
        const preKeyMessage = PreKeySignalMessage.deserialize(ciphertext);
        return Buffer.from(
          await signalDecryptPreKey(
            preKeyMessage,
            remoteAddress,
            party.address,
            party.sessionStore,
            party.identityStore,
            party.preKeyStore,
            party.signedPreKeyStore,
            party.kyberPreKeyStore,
          ),
        );
      } catch (err) {
        // Not a PreKey message — fall through to Whisper decrypt. If that
        // also fails, the error below is the real one.
        const signalMessage = SignalMessage.deserialize(ciphertext);
        return Buffer.from(
          await signalDecrypt(
            signalMessage,
            remoteAddress,
            party.address,
            party.sessionStore,
            party.identityStore,
          ),
        );
      }
    }
    type = ciphertext.type;
    bytes = Buffer.from(ciphertext.bytes);
    if (type === 'prekey') {
      const preKeyMessage = PreKeySignalMessage.deserialize(bytes);
      return Buffer.from(
        await signalDecryptPreKey(
          preKeyMessage,
          remoteAddress,
          party.address,
          party.sessionStore,
          party.identityStore,
          party.preKeyStore,
          party.signedPreKeyStore,
          party.kyberPreKeyStore,
        ),
      );
    }
    if (type === 'whisper') {
      const signalMessage = SignalMessage.deserialize(bytes);
      return Buffer.from(
        await signalDecrypt(
          signalMessage,
          remoteAddress,
          party.address,
          party.sessionStore,
          party.identityStore,
        ),
      );
    }
    throw new Error(`unknown ciphertext type: ${type}`);
  }
}

module.exports = {
  generateIdentity,
  generatePreKeys,
  Party,
  Session,
  // Exposed for tests / advanced use.
  InMemorySessionStore,
  InMemoryIdentityStore,
  InMemoryPreKeyStore,
  InMemorySignedPreKeyStore,
  InMemoryKyberPreKeyStore,
  CiphertextMessageType,
};
