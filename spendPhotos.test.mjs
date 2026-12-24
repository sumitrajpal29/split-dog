import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photoIds, readCloudPhoto, saveCloudPhoto, selectEncoding, photoBudget, hasPhoto, clearPhotoCache } from './spendPhotos.js';
import { deviceHistory, logChange, reverseGuestChange } from './history.js';
import { repeatSpend } from './spendEntry.js';

test('compression stops at target and retains the best allowed fallback', async () => {
  const jpeg = size => Buffer.alloc(size).toString('base64');
  const sizes = [470000, 330000, 220000];
  assert.equal(await selectEncoding(photoBudget.full, () => jpeg(sizes.shift())), jpeg(220000));
  const fallback = [31000, 29000, 26000];
  assert.equal(await selectEncoding(photoBudget.thumb, () => jpeg(fallback.shift())), jpeg(29000));
  assert.equal(await selectEncoding(photoBudget.thumb, () => jpeg(30001)), null);
  let calls = 0;
  await selectEncoding(photoBudget.full, () => { calls++; return jpeg(150000); });
  assert.equal(calls, 1);
});

test('only ready and locally attached photos have a list icon', () => {
  assert.ok(hasPhoto({ original: { photoId: 'local' } }));
  assert.ok(hasPhoto({ original: { spend_photos: [{ ready_at: 'today' }] } }));
  assert.ok(!hasPhoto({ original: { spend_photos: [{ ready_at: null }] } }));
  assert.ok(!hasPhoto({ original: { spend_photos: [] } }));
});

test('photo reads recheck permissions on cache hits and isolate accounts and variants', async () => {
  clearPhotoCache();
  const filters = [], reads = [];
  let available = true;
  const client = {
    from(name) { assert.equal(name, 'spend_photos'); return this; },
    select(field) { assert.equal(field, 'object_key,ready_at'); return this; },
    eq(key, value) { filters.push([key, value]); return this; },
    is(key, value) { filters.push([key, value]); return this; },
    maybeSingle() { return { data: available ? { object_key: 'random', ready_at: 'now' } : null }; },
    storage: { from(name) {
      assert.equal(name, 'expense-photos');
      return { download(path) { reads.push(path); return { data: new Blob(['jpeg']) }; } };
    } },
  };
  assert.equal(await readCloudPhoto(client, 'me', null, 'one', 'thumb'), 'anBlZw==');
  assert.deepEqual(filters.splice(0), [['expense_id', 'one'], ['owner_id', 'me'], ['group_id', null]]);
  const open = (owner = 'me', variant = 'thumb') => readCloudPhoto(client, owner, 'trip', 'one', variant);
  await open();
  assert.deepEqual(filters, [['expense_id', 'one'], ['group_id', 'trip']]);
  await open('friend');
  await open('friend', 'full');
  available = false;
  assert.equal(await open('friend'), null);
  assert.deepEqual(reads, ['random/thumb.jpg', 'random/thumb.jpg', 'random/full.jpg']);
});

test('interrupted photo upload resumes without replacing files or publishing a partial receipt', async () => {
  let ready = false;
  const uploads = [];
  const client = {
    rpc(name, params) {
      if (name === 'reserve_spend_photo') {
        assert.deepEqual(params, { p_expense: 'bill', p_group: 'trip', p_import: false });
        return { data: { key: 'unique', ready } };
      }
      assert.equal(name, 'finish_spend_photo');
      assert.deepEqual(params, { p_key: 'unique' });
      ready = true;
      return {};
    },
    storage: { from(name) {
      assert.equal(name, 'expense-photos');
      return { upload(path, body, options) {
        assert.ok(body instanceof ArrayBuffer);
        assert.equal(options.contentType, 'image/jpeg');
        assert.equal(options.upsert, false);
        uploads.push([path, Buffer.from(body).toString()]);
        if (uploads.length === 2) return { error: new Error('offline') };
        if (uploads.length === 3) return { error: { code: 'ResourceAlreadyExists' } };
        return {};
      } };
    } },
  };
  const save = () => saveCloudPhoto(client, 'trip', 'bill', { full: 'ZnVsbA==', thumb: 'dGh1bWI=' });
  await assert.rejects(save(), /offline/);
  assert.equal(ready, false);
  await save();
  assert.equal(ready, true);
  await save();
  const pair = [['unique/full.jpg', 'full'], ['unique/thumb.jpg', 'thumb']];
  assert.deepEqual(uploads, pair.concat(pair));
});

test('import uses the guest split ID mapping, repeat never copies a photo', async () => {
  const client = { rpc(name, args) {
    assert.equal(args.p_import, true);
    assert.equal(args.p_group, 'cloud-group');
    assert.equal(args.p_expense, 'local-entry');
    return { data: { ready: true } };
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
