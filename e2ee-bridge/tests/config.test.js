'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, parseDotEnv, loadDotEnvFile } = require('../bridge/config');

const KEY = 'test-api-key-0123456789abcdef';

test('loadConfig throws without BRIDGE_API_KEY', () => {
  assert.throws(() => loadConfig({}), /BRIDGE_API_KEY is required/);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: '   ' }), /BRIDGE_API_KEY is required/);
});

test('loadConfig rejects placeholder and short keys', () => {
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: 'REPLACE_ME' }), /placeholder/);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: 'short' }), /too short/);
});

test('loadConfig applies defaults', () => {
  const config = loadConfig({ BRIDGE_API_KEY: KEY });
  assert.equal(config.port, 8083);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.profileDir, './profile');
  assert.equal(config.sessionFile, './session.json');
  assert.equal(config.headless, true);
  assert.equal(config.baseUrl, 'https://www.facebook.com');
  assert.equal(config.apiKey, KEY);
});

test('loadConfig parses overrides', () => {
  const config = loadConfig({
    BRIDGE_API_KEY: KEY,
    BRIDGE_PORT: '9090',
    BRIDGE_HOST: '0.0.0.0',
    BRIDGE_HEADLESS: 'false',
    BRIDGE_PROFILE_DIR: '/tmp/p',
    BRIDGE_SESSION_FILE: '/tmp/s.json',
  });
  assert.equal(config.port, 9090);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.headless, false);
  assert.equal(config.profileDir, '/tmp/p');
  assert.equal(config.sessionFile, '/tmp/s.json');
});

test('loadConfig parses BRIDGE_WATCH_THREAD_ID', () => {
  const config = loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_WATCH_THREAD_ID: '123456789012345' });
  assert.equal(config.watchThreadId, '123456789012345');
  assert.equal(loadConfig({ BRIDGE_API_KEY: KEY }).watchThreadId, null);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_WATCH_THREAD_ID: 'abc' }), /BRIDGE_WATCH_THREAD_ID must be a numeric thread id/);
});

test('loadConfig rejects a bad port', () => {
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_PORT: 'abc' }), /BRIDGE_PORT/);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_PORT: '0' }), /BRIDGE_PORT/);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_PORT: '99999' }), /BRIDGE_PORT/);
});

test('loadConfig rejects a bad headless flag', () => {
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_HEADLESS: 'maybe' }), /BRIDGE_HEADLESS/);
});

test('loadConfig rejects a non-https base URL', () => {
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_BASE_URL: 'http://example.com' }), /BRIDGE_BASE_URL/);
  assert.throws(() => loadConfig({ BRIDGE_API_KEY: KEY, BRIDGE_BASE_URL: 'not a url' }), /BRIDGE_BASE_URL/);
});

test('parseDotEnv handles comments, quotes, blanks', () => {
  const out = parseDotEnv('# comment\n\nFOO=bar\nQUOTED="a b"\nSINGLE=\'x\'\nEMPTY=\nBAD LINE\n');
  assert.equal(out.FOO, 'bar');
  assert.equal(out.QUOTED, 'a b');
  assert.equal(out.SINGLE, 'x');
  assert.equal(out.EMPTY, '');
  assert.equal(out.BAD, undefined);
});

test('loadDotEnvFile loads into env without overriding existing keys', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'BRIDGE_PORT=7777\nBRIDGE_API_KEY=from-file-key-0123456789\n');
  const env = { BRIDGE_PORT: '8888' };
  const loaded = loadDotEnvFile(file, env);
  assert.equal(env.BRIDGE_PORT, '8888');
  assert.equal(env.BRIDGE_API_KEY, 'from-file-key-0123456789');
  assert.deepEqual(loaded, ['BRIDGE_API_KEY']);
  assert.deepEqual(loadDotEnvFile(path.join(dir, 'missing.env'), env), []);
});

test('loadDotEnvFile with overwrite:true lets the file win over inherited env', () => {
  // Regression test for the live failure where a stale BRIDGE_SESSION_FILE
  // inherited from pm2/shell silently defeated the .env file: the bridge
  // logged "no session file found" while session.json existed at the
  // configured path. server.js loads the bridge's own .env with
  // overwrite:true so the file is authoritative for bridge settings.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'BRIDGE_PORT=7777\nBRIDGE_API_KEY=from-file-key-0123456789\n');
  const env = { BRIDGE_PORT: '8888' };
  const loaded = loadDotEnvFile(file, env, { overwrite: true });
  assert.equal(env.BRIDGE_PORT, '7777');
  assert.equal(env.BRIDGE_API_KEY, 'from-file-key-0123456789');
  assert.deepEqual(loaded, ['BRIDGE_PORT', 'BRIDGE_API_KEY']);
  // Keys the file does NOT set are left alone.
  const env2 = { BRIDGE_PORT: '8888', BRIDGE_HOST: '1.2.3.4' };
  loadDotEnvFile(file, env2, { overwrite: true });
  assert.equal(env2.BRIDGE_HOST, '1.2.3.4');
});
