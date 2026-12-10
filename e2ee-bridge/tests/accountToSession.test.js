'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAccount, normalizeSameSite } = require('../scripts/account-to-session');

test('parseAccount normalizes Cookie-Editor sameSite spellings', () => {
  const cookies = parseAccount(JSON.stringify([
    { name: 'c_user', value: 'fake-user', domain: 'facebook.com', sameSite: 'no_restriction' },
    { name: 'xs', value: 'fake-xs', domain: '.facebook.com', sameSite: 'unspecified' },
    { key: 'datr', value: 'fake-datr', domain: '.facebook.com', sameSite: 'lax' },
    { name: 'sb', value: 'fake-sb', domain: '.facebook.com' },
  ]));
  assert.deepEqual(cookies.map((c) => c.sameSite), ['None', 'None', 'Lax', 'None']);
  assert.equal(cookies[2].name, 'datr'); // `key` field still supported
});

test('parseAccount cookie-string branch still defaults sameSite to None', () => {
  const cookies = parseAccount('c_user=fake-user; xs=fake-xs');
  assert.deepEqual(cookies.map((c) => c.sameSite), ['None', 'None']);
});

test('normalizeSameSite maps every spelling Playwright rejects', () => {
  assert.equal(normalizeSameSite('no_restriction'), 'None');
  assert.equal(normalizeSameSite('unspecified'), 'None');
  assert.equal(normalizeSameSite('lax'), 'Lax');
  assert.equal(normalizeSameSite('STRICT'), 'Strict');
  assert.equal(normalizeSameSite('None'), 'None');
  assert.equal(normalizeSameSite(undefined), 'None');
  assert.equal(normalizeSameSite('garbage'), 'None');
});
