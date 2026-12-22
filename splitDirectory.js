import { balancesFor, suggestPayments } from './ledger.js';
import { UserError } from './errors.js';

export const localOnly = item => item.kind === 'person' || item.kind === 'payment_option';
const time = stamp => +new Date(stamp || 0) || 0;
const recent = (a, b) => b.lastUsed - a.lastUsed || a.name.localeCompare(b.name);
export const personKey = (group, member) => member.personId ?? group.id + ':' + member.id;

export function peopleFromInput(text, nextId) {
  const names = text.split(',').map(name => name.trim()).filter(Boolean);
  if (!names.length) throw new UserError('Enter a name.');
  if (names.some(name => name.length > 100)) throw new UserError('Use up to 100 characters per name.');
  if (new Set(['you', ...names.map(name => name.toLowerCase())]).size !== names.length + 1)
    throw new UserError('Use different names. You’re already included.');
  return names.map(name => ({ id: nextId(), name, kind: 'person', createdAt: Date.now() }));
}

export function namedGroup(name, people, nextId) {
  if (!name.trim() || name.trim().length > 100) throw new UserError('Enter a group name of up to 100 characters.');
  if (!people.length) throw new UserError('Choose at least one other person.');
  if (new Set(['you', ...people.map(p => p.name.toLowerCase())]).size !== people.length + 1)
    throw new UserError('Give each person in this group a different name.');
  const self = nextId();
  return { id: nextId(), name: name.trim(), kind: 'named', createdAt: Date.now(), self, entries: [],
    members: [{ id: self, name: 'You' }, ...people.map(p => ({ id: nextId(), name: p.name, personId: p.id }))] };
}

export function cloudGroups(rows, owner) {
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row.group_id) ?? { id: row.group_id, name: row.name, kind: row.kind,
      creator: row.created_by, createdAt: row.created_at, members: [], balances: {} };
    if (row.user_id === owner) group.self = row.id;
    group.members.push({ id: row.id, name: row.display_name, user_id: row.user_id,
      personId: row.person_id, lastUsed: time(row.last_used) });
    group.balances[row.id] = Number(row.balance_paise);
    groups.set(group.id, group);
  }
  return [...groups.values()].filter(group => group.self);
}

// The same net settlement plan drives both person balances and the Record buttons.
// A person is linked by an explicit selection or a stable ID, never by matching names.
export function splitDirectory(groups, contacts = []) {
  const people = new Map();
  for (const item of contacts) {
    if (!item.claimedBy) people.set(item.id, { id: item.id, name: item.name, balance: 0, ledgers: [],
      lastUsed: time(item.createdAt ?? item.created_at) });
  }
  const all = [];
  for (const source of groups) {
    if (source.claimedBy || !source.members?.length) continue;
    if (source.kind === 'one_off' && source.entries?.length === 0) continue;
    const self = source.self ?? source.members[0].id;
    const balances = source.balances ?? balancesFor(source);
    const group = { ...source, self, balance: balances[self] ?? 0, lastUsed: time(source.createdAt) };
    const used = new Map();
    for (const entry of source.entries ?? []) {
      const date = time(entry.createdAt ?? entry.spentOn);
      group.lastUsed = Math.max(group.lastUsed, date);
      const ids = entry.kind === 'expense' ? [entry.payer, ...entry.shares.map(s => s.member)] : [entry.from, entry.to];
      for (const id of ids) used.set(id, Math.max(used.get(id) ?? 0, date));
    }
    const amounts = new Map();
    for (const p of suggestPayments(balances)) {
      if (p.from === self) amounts.set(p.to, -p.amount);
      if (p.to === self) amounts.set(p.from, p.amount);
    }
    for (const m of group.members) {
      const lastUsed = Math.max(time(source.createdAt), used.get(m.id) ?? 0, m.lastUsed ?? 0);
      group.lastUsed = Math.max(group.lastUsed, lastUsed);
      if (m.id === self) continue;
      const id = personKey(source, m);
      const person = people.get(id) ?? { id, name: m.name, balance: 0, ledgers: [], lastUsed: 0 };
      const balance = amounts.get(m.id) ?? 0;
      person.balance += balance;
      if (lastUsed >= person.lastUsed) { person.lastUsed = lastUsed; person.name = m.name; }
      person.ledgers.push({ group, member: m.id, balance, lastUsed });
      people.set(id, person);
    }
    all.push(group);
  }
  const list = [...people.values()].sort(recent);
  for (const person of list) person.ledgers.sort((a,b) => b.lastUsed - a.lastUsed);
  all.sort(recent);
  return { all, people: list, groups: all.filter(g => g.kind !== 'one_off') };
}

function movements(row) {
  const self = row.self ?? row.members?.[0]?.id;
  const entries = row.kind === 'personal' ? [row] : row.entries ?? [];
  return entries.flatMap(entry => {
    const { accountId, spentOn, createdAt, amount } = entry;
    if (!accountId) return [];
    const paid = entry.kind === 'personal' || (entry.kind === 'expense' && entry.payer === self) ||
      (entry.kind === 'payment' && entry.from === self);
    const received = entry.kind === 'payment' && entry.to === self;
    if (!paid && !received) return [];
    return [{ accountId, spentOn, createdAt, delta: paid ? -amount : amount }];
  });
}

// Imports move the bills, but the device's wallet still paid for them.
// Keep only dated account adjustments, without names or bill details.
export function finishImport(rows, id, owner) {
  const record = rows.find(i => i.id === id && i.claimedBy === owner);
  if (!record) return rows;
  const changes = movements(record);
  return rows.filter(i => i !== record).map(row => {
    if (row.kind !== 'payment_option') return row;
    const linked = changes.filter(c => c.accountId === row.id);
    return linked.length ? { ...row, imported: [...(row.imported ?? []), ...linked] } : row;
  });
}

export function deviceAccounts(items, today) {
  const accounts = items.filter(row => row.kind === 'payment_option').map(row =>
    ({ id: row.id, name: row.name, kind: 'cash', balance_paise: row.opening, lastUsed: time(row.createdAt) }));
  const byId = new Map(accounts.map(a => [a.id, a]));
  for (const row of items) {
    if (row.claimedBy) continue;
    for (const change of row.kind === 'payment_option' ? row.imported ?? [] : movements(row)) {
      const account = byId.get(change.accountId);
      if (!account || change.spentOn > today) continue;
      account.balance_paise += change.delta;
      account.lastUsed = Math.max(account.lastUsed, time(change.createdAt ?? change.spentOn));
    }
  }
  return accounts.sort(recent);
}

export async function loadDirectory(client, owner) {
  async function read(makeQuery) {
    const rows = [];
    for (;;) {
      const { data, error } = await makeQuery().range(rows.length, rows.length + 99);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 100) return rows;
    }
  }
  const [members, contacts] = await Promise.all([
    read(() => client.from('my_split_members').select('*').order('group_id').order('id')),
    read(() => client.from('split_people').select('id,name,created_at').eq('owner_id', owner).order('id')),
  ]);
  return splitDirectory(cloudGroups(members, owner), contacts);
}
