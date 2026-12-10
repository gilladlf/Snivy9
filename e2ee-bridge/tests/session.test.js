'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  loadSessionCookies,
  validateCookies,
  sessionExample,
  writeSessionExample,
  PLACEHOLDER_VALUE,
} = require('../bridge/session');

function tmpFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-session-'));
  const file = path.join(dir, 'session.json');
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
}

// Obviously fake cookie values — test data only, never real credentials.
function goodCookies() {
  return [
    { name: 'c_user', value: 'fake-user-id-for-tests', domain: '.facebook.com', path: '/' },
    { name: 'xs', value: 'fake-xs-value-for-tests', domain: '.facebook.com', path: '/' },
  ];
}

test('loadSessionCookies accepts a JSON array of cookies', () => {
  const file = tmpFile(JSON.stringify(goodCookies()));
  const cookies = loadSessionCookies(file);
  assert.equal(cookies.length, 2);
  assert.equal(cookies[0].name, 'c_user');
});

test('loadSessionCookies accepts a {cookies:[...]} object', () => {
  const file = tmpFile(JSON.stringify({ cookies: goodCookies() }));
  const cookies = loadSessionCookies(file);
  assert.equal(cookies.length, 2);
});

test('loadSessionCookies throws ENOENT for a missing file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-session-')), 'nope.json');
  assert.throws(
    () => loadSessionCookies(file),
    (err) => err.code === 'ENOENT' && /session file not found/.test(err.message),
  );
});

test('loadSessionCookies throws on invalid JSON', () => {
  const file = tmpFile('{not json');
  assert.throws(() => loadSessionCookies(file), /not valid JSON/);
});

test('loadSessionCookies throws on the wrong shape', () => {
  const file = tmpFile(JSON.stringify({ nope: true }));
  assert.throws(() => loadSessionCookies(file), /must be a JSON array/);
});

test('loadSessionCookies throws when a required cookie is missing', () => {
  const file = tmpFile(JSON.stringify([
    { name: 'c_user', value: 'fake-user-id-for-tests', domain: '.facebook.com', path: '/' },
  ]));
  assert.throws(() => loadSessionCookies(file), /missing required cookie "xs"/);
});

test('loadSessionCookies rejects placeholder values', () => {
  const file = tmpFile(JSON.stringify(sessionExample()));
  assert.throws(() => loadSessionCookies(file), /placeholder value/);
});

test('loadSessionCookies rejects a cookie missing its domain', () => {
  const cookies = goodCookies();
  delete cookies[0].domain;
  const file = tmpFile(JSON.stringify(cookies));
  assert.throws(() => loadSessionCookies(file), /missing a domain/);
});

test('validateCookies accepts good cookies and rejects an empty list', () => {
  assert.deepEqual(validateCookies(goodCookies()), { ok: true, errors: [] });
  assert.equal(validateCookies([]).ok, false);
  assert.equal(validateCookies('nope').ok, false);
});

test('sessionExample uses obviously fake placeholder values everywhere', () => {
  const example = sessionExample();
  assert.ok(Array.isArray(example.cookies));
  assert.ok(example.cookies.length >= 2);
  for (const cookie of example.cookies) {
    assert.equal(cookie.value, PLACEHOLDER_VALUE);
  }
  // The example itself must fail validation (it is not a real session).
  assert.equal(validateCookies(example.cookies).ok, false);
});

test('writeSessionExample writes a parseable example file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-session-'));
  const file = path.join(dir, 'session.json.example');
  writeSessionExample(file);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(parsed, sessionExample());
});

test('loadSessionCookies normalizes sameSite for Playwright', () => {
  // Cookie-Editor / fbstate spellings that Playwright's addCookies rejects.
  const cookies = [
    { name: 'c_user', value: 'fake-user-id-for-tests', domain: '.facebook.com', path: '/', sameSite: 'no_restriction' },
    { name: 'xs', value: 'fake-xs-value-for-tests', domain: '.facebook.com', path: '/', sameSite: 'unspecified' },
    { name: 'datr', value: 'fake-datr-for-tests', domain: '.facebook.com', path: '/', sameSite: 'lax' },
    { name: 'sb', value: 'fake-sb-for-tests', domain: '.facebook.com', path: '/', sameSite: 'STRICT' },
    { name: 'fr', value: 'fake-fr-for-tests', domain: '.facebook.com', path: '/' },
  ];
  const file = tmpFile(JSON.stringify({ cookies }));
  const loaded = loadSessionCookies(file);
  assert.deepEqual(loaded.map((c) => c.sameSite), ['None', 'None', 'Lax', 'Strict', 'None']);
  // Every normalized value must be one Playwright accepts.
  for (const cookie of loaded) {
    assert.ok(['Strict', 'Lax', 'None'].includes(cookie.sameSite));
  }
});
