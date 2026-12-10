'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SELECTORS, allSelectors } = require('../bridge/selectors');

test('every selector entry has a non-empty primary, fallbacks, description, and fragile flag', () => {
  const targets = Object.keys(SELECTORS);
  assert.ok(targets.length >= 10, `expected many targets, got ${targets.length}`);
  for (const target of targets) {
    const entry = SELECTORS[target];
    assert.equal(typeof entry.primary, 'string', `${target}.primary`);
    assert.ok(entry.primary.length > 0, `${target}.primary must be non-empty`);
    assert.ok(Array.isArray(entry.fallbacks), `${target}.fallbacks`);
    for (const fallback of entry.fallbacks) {
      assert.equal(typeof fallback, 'string', `${target} fallback`);
      assert.ok(fallback.length > 0, `${target} fallback must be non-empty`);
    }
    assert.equal(typeof entry.description, 'string', `${target}.description`);
    assert.ok(entry.description.length > 0, `${target}.description must be non-empty`);
    assert.equal(entry.fragile, true, `${target} must be flagged FRAGILE`);
  }
});

test('allSelectors returns primary first, then fallbacks', () => {
  const list = allSelectors('composer');
  assert.equal(list[0], SELECTORS.composer.primary);
  assert.deepEqual(list.slice(1), SELECTORS.composer.fallbacks);
});

test('allSelectors throws for an unknown target', () => {
  assert.throws(() => allSelectors('nope'), /unknown selector target/);
});

test('composer primary is the reported div[aria-label="Message"]', () => {
  assert.equal(SELECTORS.composer.primary, 'div[aria-label="Message"]');
});

test('PIN selectors match the researched dialog shape', () => {
  assert.equal(SELECTORS.pinDialog.primary, 'div[role="dialog"]');
  assert.equal(SELECTORS.pinInput.primary, 'input[type="password"]');
  assert.ok(SELECTORS.pinInput.fallbacks.some((s) => s.includes('placeholder') && s.includes('PIN')));
  assert.ok(SELECTORS.pinInput.fallbacks.some((s) => s.includes('maxlength="6"')));
});
