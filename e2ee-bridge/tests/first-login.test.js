'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { profileCopyCommands } = require('../scripts/first-login');

test('profileCopyCommands names the local profile and the VPS destination', () => {
  const out = profileCopyCommands('/home/user/e2ee-bridge/profile');
  assert.match(out, /\/home\/user\/e2ee-bridge\/profile/);
  assert.match(out, /\/data\/goat2\/ariyan-goat2-push\/e2ee-bridge\/profile/);
  assert.match(out, /pm2 restart goat2/);
  assert.match(out, /\/health/);
  assert.match(out, /e2eeReady/);
});
