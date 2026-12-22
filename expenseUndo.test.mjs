import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expenseReceipt } from './expenseUndo.js';

const entry = { id: 'expense', description: 'Metro', amount: 6050 };
const personal = { mode: 'Personal', entry };
const split = { mode: 'Split', entry, groupId: 'trip' };
const saved = { id: entry.id, updated_at: 'v1' };
const never = () => assert.fail('The undo must not contact the ledger');

test('unconfirmed writes and mismatched receipts do not offer quick undo', () => {
  const queued = expenseReceipt('me', personal, undefined, never, never);
  assert.deepEqual(queued, { ...entry, pending: true });
  for (const result of [{ id: entry.id }, { ...saved, id: 'another' }, { ...saved, group_id: 'other' }]) {
    assert.equal(expenseReceipt('me', split, result, never, never).undo, undefined);
  }
});

test('undo refuses a pending retry or a changed account', async () => {
  const pending = expenseReceipt('me', personal, saved, async () => 'job', never);
  await assert.rejects(pending.undo, /pending/);
  const signedOut = expenseReceipt('me', personal, saved, async () => null, async owner => {
    assert.equal(owner, 'me');
    throw new Error('Sign in to the original account');
  });
  await assert.rejects(signedOut.undo, /original account/);
});

test('personal undo deletes only the original owner, id and version', async () => {
  const filters = {};
  const query = {
    delete() { return this; },
    eq(key, value) { filters[key] = value; return this; },
    select(fields) { assert.equal(fields, 'id'); return this; },
    single() { return { data: { id: entry.id } }; },
  };
  const result = expenseReceipt('me', personal, saved, () => null, async owner => {
    assert.equal(owner, 'me');
    return { from(table) { assert.equal(table, 'personal_expenses'); return query; } };
  });
  assert.equal(result.pending, false);
  assert.equal(await result.undo(), undefined);
  assert.deepEqual(filters, { owner_id: 'me', id: entry.id, updated_at: 'v1' });
});

test('split undo passes the created version and rejects subsequent edits without a second delete', async () => {
  const calls = [];
  const client = {
    rpc(name, args) {
      calls.push([name, args]);
      return { error: new Error('Expense changed') };
    },
  };
  const row = { ...saved, group_id: 'trip' };
  const result = expenseReceipt('me', split, [row], () => null, async () => client);
  row.updated_at = 'v2';
  await assert.rejects(result.undo, /Expense changed/);
  assert.deepEqual(calls, [['delete_group_expense', { p_group: 'trip', p_id: entry.id, p_version: 'v1' }]]);
});
