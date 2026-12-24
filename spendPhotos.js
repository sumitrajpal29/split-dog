import base64 from 'base64-js';

const bucket = 'expense-photos';
export const photoBudget = {
  full: { target: 250000, maximum: 450000, quality: [0.82, 0.71, 0.60] },
  thumb: { target: 25000, maximum: 30000, quality: [0.73, 0.58, 0.45] },
};

export async function selectEncoding({ target, maximum, quality }, encode) {
  let best = null;
  for (const level of quality) {
    const value = await encode(level);
    if (!value) continue;
    const bytes = base64.byteLength(value);
    if (bytes <= target) return value;
    if (bytes <= maximum && !best) best = value;
  }
  return best;
}

export function photoIds(items) {
  const ids = new Set();
  for (const item of items) {
    if (item.photoId) ids.add(item.photoId);
    for (const entry of item.entries ?? []) if (entry.photoId) ids.add(entry.photoId);
  }
  return ids;
}

export function hasPhoto(row) {
  const entry = row.original;
  const refs = entry?.spend_photos;
  return !!(entry?.photoId || (Array.isArray(refs) ? refs.some(p => p.ready_at) : refs?.ready_at));
}

export async function saveCloudPhoto(client, groupId, expenseId, pair, importing = false) {
  const { data, error } = await client.rpc('reserve_spend_photo', {
    p_group: groupId ?? null, p_expense: expenseId, p_import: importing,
  });
  if (error) throw error;
  if (data.ready) return;
  const storage = client.storage.from(bucket);
  for (const variant of ['full', 'thumb']) {
    const bytes = base64.toByteArray(pair[variant]);
    const result = await storage.upload(data.key + '/' + variant + '.jpg', bytes.buffer, {
      contentType: 'image/jpeg', upsert: false, cacheControl: '0',
    });
    // A retry after a partial upload can encounter the immutable first file.
    // The final RPC verifies both files before publishing either.
    const issue = result.error;
    if (issue && !['Duplicate', 'ResourceAlreadyExists', 'KeyAlreadyExists'].includes(issue.code) && Number(issue.statusCode) !== 409) throw issue;
  }
  const published = await client.rpc('finish_spend_photo', { p_key: data.key });
  if (published.error) throw published.error;
}

const cache = new Map();
export function clearPhotoCache() { cache.clear(); }

async function blobJpeg(blob) {
  if (blob.arrayBuffer) return base64.fromByteArray(new Uint8Array(await blob.arrayBuffer()));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

export async function readCloudPhoto(client, owner, groupId, expenseId, variant) {
  // Recheck the bill's current membership before serving even an in-memory hit.
  const query = client.from('spend_photos').select('object_key,ready_at').eq('expense_id', expenseId);
  const { data, error } = await (groupId ? query.eq('group_id', groupId)
    : query.eq('owner_id', owner).is('group_id', null)).maybeSingle();
  if (error) throw error;
  if (!data?.ready_at) return null;
  const path = data.object_key + '/' + variant + '.jpg';
  const key = owner + ':' + path;
  if (cache.has(key)) return cache.get(key);
  const result = await client.storage.from(bucket).download(path, {}, { cache: 'no-store' });
  if (result.error) throw result.error;
  const jpeg = await blobJpeg(result.data);
  if (cache.size >= 12) cache.delete(cache.keys().next().value);
  cache.set(key, jpeg);
  return jpeg;
}
