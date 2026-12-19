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
    if (!group) throw Error('This group has moved to an account. Reopen your groups.');
    const before = group.entries.find(e => e.id === (original ?? entry).id);
    if (original && JSON.stringify(before) !== JSON.stringify(original)) throw Error('Expense changed. Refresh and try again.');
    const entries = !entry ? group.entries.filter(e => e !== before)
      : before ? group.entries.map(e => e === before ? entry : e) : [entry, ...group.entries];
    const history = (entry ?? before).kind === 'expense' ? logChange(group, before, entry) : group.history;
    return items.map(i => i === group ? { ...group, entries, history } : i);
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

function logChange(group, before, after) {
  function snapshot(entry) {
    if (!entry) return null;
    const name = id => group.members.find(m => m.id === id)?.name;
    return { description: entry.description, amount: entry.amount, day: entry.spentOn,
      method: entry.mode, payer: name(entry.payer),
      shares: entry.shares.map(s => ({ name: name(s.member), amount: s.amount })) };
  }
  const event = { actor: 'This device', happened_at: Date.now(),
    action: !after ? 'deleted' : before ? 'edited' : 'added',
    previous: snapshot(before), current_entry: snapshot(after) };
  return [event, ...(group.history ?? [])];
}

export function changeGuestPersonal(original, replacement) {
  return change(items => {
    const item = items.find(i => i.kind === 'personal' && i.id === original.id && !i.claimedBy);
    if (!item || JSON.stringify(item) !== JSON.stringify(original)) throw Error('Expense changed. Refresh and try again.');
    return replacement ? items.map(i => i === item ? { ...item, ...replacement } : i) : items.filter(i => i !== item);
  });
}
