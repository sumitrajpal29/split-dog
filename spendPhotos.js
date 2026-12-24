export const maxPhotoLength = 600000;

export function photoIds(items) {
  const ids = new Set();
  for (const item of items) {
    if (item.photoId) ids.add(item.photoId);
    for (const entry of item.entries ?? []) if (entry.photoId) ids.add(entry.photoId);
  }
  return ids;
}

// No image bytes in expense RPCs, shared metadata or list queries.
export async function saveCloudPhoto(client, groupId, expenseId, jpeg, importing = false) {
  const { error } = await client.rpc('save_spend_photo', {
    p_group: groupId ?? null, p_expense: expenseId, p_jpeg: jpeg, p_import: importing,
  });
  if (error) throw error;
}

export async function readCloudPhoto(client, owner, groupId, expenseId) {
  const query = client.from('spend_photos').select('jpeg')
    .eq('expense_id', expenseId);
  const { data, error } = await (groupId ? query.eq('group_id', groupId) : query.eq('owner_id', owner).is('group_id', null)).maybeSingle();
  if (error) throw error;
  return data?.jpeg ?? null;
}

// Persist a checkpoint before uploading so a photo retry never replays the bill.
export async function syncPhotoAfterSave(client, job, submit, checkpoint) {
  const saved = job.saved ?? await submit();
  if (!job.photo) return saved;
  if (!job.saved) await checkpoint({ ...job, saved });
  try {
    await saveCloudPhoto(client, job.groupId, job.entry.id, job.photo);
  } catch (issue) {
    // The expense may have been deleted on another device while offline.
    if (issue.code !== '23503') throw issue;
  }
  return saved;
}
