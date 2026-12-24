import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photoIds, readCloudPhoto, saveCloudPhoto, syncPhotoAfterSave } from './spendPhotos.js';
import { deviceHistory, logChange, reverseGuestChange } from './history.js';
import { repeatSpend } from './spendEntry.js';

test('personal photo reads are owner scoped, split reads use the bill and participant policy', async () => {
  const filters = [];
  const client = {
    from(name) { assert.equal(name, 'spend_photos'); return this; },
    select(field) { assert.equal(field, 'jpeg'); return this; },
    eq(key, value) { filters.push([key, value]); return this; },
    is(key, value) { filters.push([key, value]); return this; },
    maybeSingle() { return { data: { jpeg: 'receipt' } }; },
  };
  assert.equal(await readCloudPhoto(client, 'me', null, 'one'), 'receipt');
  assert.deepEqual(filters.splice(0), [['expense_id', 'one'], ['owner_id', 'me'], ['group_id', null]]);
  await readCloudPhoto(client, 'me', 'trip', 'one');
  assert.deepEqual(filters, [['expense_id', 'one'], ['group_id', 'trip']]);
});

test('offline photo retry resumes after the expense write and preserves the original receipt', async () => {
  const job = { photo: 'jpeg', groupId: 'trip', entry: { id: 'bill' } };
  const saved = { id: 'bill', updated_at: 'v1' };
  let pending;
  let attempts = 0;
  const client = { rpc(name, params) {
    assert.equal(name, 'save_spend_photo');
    assert.deepEqual(params, { p_expense: 'bill', p_group: 'trip', p_jpeg: 'jpeg', p_import: false });
    return ++attempts === 1 ? { error: new Error('offline') } : {};
  } };
  await assert.rejects(syncPhotoAfterSave(client, job, () => saved, value => { pending = value; }), /offline/);
  assert.equal(await syncPhotoAfterSave(client, pending, assert.fail, assert.fail), saved);
  assert.equal(attempts, 2);
  assert.equal(await syncPhotoAfterSave(null, { entry: {} }, () => saved, assert.fail), saved);
});

test('import uses the guest split ID mapping, repeat never copies a photo', async () => {
  const client = { rpc(name, args) {
    assert.equal(args.p_import, true);
    assert.equal(args.p_group, 'cloud-group');
    assert.equal(args.p_expense, 'local-entry');
    return {};
  } };
  await saveCloudPhoto(client, 'cloud-group', 'local-entry', 'image', true);
  const next = repeatSpend({ description: 'Meal', amount: 4500, photoId: 'local-entry', photo: 'image' });
  assert.ok(!('photoId' in next) && !('photo' in next));
});

test('deleted guest receipts are excluded from live photo IDs and undo restores just the spend', () => {
  const entry = { kind: 'expense', id: 'e', payer: 'me', photoId: 'e', amount: 100, shares: [{ member: 'me', amount: 100 }] };
  const group = { id: 'g', members: [{ id: 'me', name: 'You' }], entries: [] };
  group.history = logChange(group, entry, null);
  assert.deepEqual([...photoIds([group, { photoId: 'p' }])], ['p']);
  const restored = reverseGuestChange(group, deviceHistory(group)[0]);
  assert.equal(restored.entries[0].photoId, undefined);
  assert.deepEqual(restored.history[0].after, restored.entries[0]);
});
