import AsyncStorage from '@react-native-async-storage/async-storage';

// Keep the original key and array so existing local ledgers remain importable.
const key = 'split-dog-ledger-v1';
let queue = Promise.resolve();
export async function guestItems() {
  const raw = await AsyncStorage.getItem(key);
  return raw ? JSON.parse(raw) : [];
}

async function change(transform) {
  async function write() {
    const items = transform(await guestItems());
    await AsyncStorage.setItem(key, JSON.stringify(items));
    return items;
  }
  if (globalThis.navigator?.locks) return navigator.locks.request(key, write);
  const job = queue.then(write);
  queue = job.catch(() => {});
  return job;
}

export function addGuestItem(item) {
  return change(items => items.some(i => i.id === item.id) ? items : [...items, item]);
}

export function writeGuestEntry(id, entry) {
  return change(items => {
    const group = items.find(i => i.id === id && !i.claimedBy);
    if (!group) throw Error('This group has moved to an account. Reopen your groups.');
    const entries = group.entries.some(e => e.id === entry.id)
      ? group.entries.map(e => e.id === entry.id ? entry : e) : [entry, ...group.entries];
    return items.map(i => i === group ? { ...group, entries } : i);
  });
}

// Reserve before sending. If the network fails, only this account can retry.
export async function importGuestItem(id, owner, self, upload) {
  if (!owner) throw Error('Sign in to import.');
  const items = await change(rows => {
    const item = rows.find(i => i.id === id);
    if (!item || (item.claimedBy && item.claimedBy !== owner)) throw Error('Item unavailable. Refresh the list.');
    return rows.map(i => i === item ? { ...i, claimedBy: owner, claimSelf: i.self ?? self } : i);
  });
  await upload(items.find(i => i.id === id));
  return change(rows => rows.filter(i => !(i.id === id && i.claimedBy === owner)));
}
