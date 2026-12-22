import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homePreferences, moveSection } from './homePreferences.js';

test('preferences keep one instance of each supported home section', () => {
  const prefs = homePreferences({ order: ['recent', 'gone', 'recent'], hiddenSections: ['gone', 'splits'], limit: -5 });
  assert.deepEqual(prefs.order, ['recent','splits','insight','recurring']);
  assert.deepEqual(prefs.hiddenSections, ['splits']);
  assert.equal(prefs.limit, null);
  assert.deepEqual(homePreferences(prefs), prefs);
});

test('home section reordering keeps other sections in place and respects boundaries', () => {
  const order = homePreferences().order;
  assert.deepEqual(moveSection(order, 'splits', -1), order);
  assert.deepEqual(moveSection(order, 'recurring', 1), order);
  assert.deepEqual(moveSection(order, 'recent', -1), ['recent', 'splits', 'insight', 'recurring']);
  assert.equal(order[0], 'splits');
});
