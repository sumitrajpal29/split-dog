import { finishImport } from './splitDirectory.js';
import { UserError } from './errors.js';
import { logChange, convertGuestPurchase, undoDeviceHistory } from './history.js';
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
  if (item.members && item.entries[0]?.kind === 'expense') {
    item = { ...item, history: logChange(item, null, item.entries[0]) };
  }
  return change(items => items.some(i => i.id === item.id) ? items : [...items, item]);
}

export function writeGuestEntry(id, entry, original) {
  return change(items => {
    const group = items.find(i => i.id === id && !i.claimedBy);
    if (!group) throw new UserError('This group has moved to an account. Reopen your groups.');
    const before = group.entries.find(e => e.id === (original ?? entry).id);
    if (original && JSON.stringify(before) !== JSON.stringify(original)) throw new UserError('Expense changed. Refresh and try again.');
    const entries = !entry ? group.entries.filter(e => e !== before)
      : before ? group.entries.map(e => e === before ? entry : e) : [entry, ...group.entries];
    const history = (entry ?? before).kind === 'expense' ? logChange(group, before, entry) : group.history;
    return items.map(i => i === group ? { ...group, entries, history } : i);
  });
}

// Reserve before sending. If the network fails, only this account can retry.
export async function importGuestItem(id, owner, self, upload) {
  if (!owner) throw new UserError('Sign in to import.');
  const items = await change(rows => {
    const item = rows.find(i => i.id === id);
    if (!item || (item.claimedBy && item.claimedBy !== owner)) throw new UserError('Item unavailable. Refresh the list.');
    return rows.map(i => i === item ? { ...i, claimedBy: owner, claimSelf: i.self ?? self } : i);
  });
  // Undo snapshots can include deleted device entries and private details.
  const { history, ...record } = items.find(i => i.id === id);
  await upload(record);
  return change(rows => finishImport(rows, id, owner));
}

export function undoGuestHistory(event, newId) {
  return change(items => undoDeviceHistory(items, event, newId));
}

export function convertGuestExpense(original, target, entry, oneOff) {
  return change(items => convertGuestPurchase(items, original, target, entry, oneOff));
}

export function changeGuestPersonal(original, replacement) {
  return change(items => {
    const item = items.find(i => i.kind === 'personal' && i.id === original.id && !i.claimedBy);
    if (!item || JSON.stringify(item) !== JSON.stringify(original)) throw new UserError('Expense changed. Refresh and try again.');
    return replacement ? items.map(i => i === item ? { ...item, ...replacement } : i) : items.filter(i => i !== item);
  });
}

export function saveGuestRecords(records) {
  return change(items => [...items, ...records.filter(row => !items.some(i => i.id === row.id))]);
}

export function renameGuestGroup(group, name) {
  return change(items => {
    const live = items.find(i => i.id === group.id && i.members && !i.claimedBy && i.kind !== 'one_off');
    if (!live || live.name !== group.name) throw new UserError('The group changed. Reopen it and try again.');
    return items.map(item => item === live ? { ...item, name } : item);
  });
}
