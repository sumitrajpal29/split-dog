import { categoryKey, categoryLabel } from './categories.js';
import { parseMoney } from './ledger.js';
import { deviceDate, personalRow } from './spending.js';

export const historyPageSize = 30;

function newestFirst(a, b) {
  const created = row => +new Date(row.original.created_at ?? row.original.createdAt ?? 0);
  return b.day.localeCompare(a.day) || created(b) - created(a);
}

// Keep the original record intact for version-checked edits. A shared expense
// shows the viewer's share, or the full bill (labelled) if they were excluded.
function groupRow(group, original, repayment) {
  const { members, self } = group;
  const name = id => id === self ? 'You' : members.find(m => m.id === id)?.name ?? 'Member';
  const amount = Number(original.amount_paise ?? original.amount);
  const day = original.spent_on ?? original.spentOn ?? deviceDate(original.created_at ?? original.createdAt);
  const base = { id: original.id, original, amount, group, day };
  if (repayment) {
    const from = original.from_member_id ?? original.from;
    const to = original.to_member_id ?? original.to;
    return { ...base, id: 'payment-' + original.id, repayment: true, description: 'Repayment',
      subtitle: name(from) + ' → ' + name(to) + ' · ' + group.name,
      people: members.filter(m => m.id === from || m.id === to).map(m => m.name).join(' '),
      accountId: original.repayment_funding?.[0]?.account_id ?? original.accountId };
  }
  const shares = original.expense_shares ?? original.shares;
  const payer = original.payer_id ?? original.payer;
  const participants = new Set([payer, ...shares.map(s => s.member_id ?? s.member)]);
  const own = shares.find(s => (s.member_id ?? s.member) === self);
  return { ...base, description: original.description, shared: true, groupTotal: !own,
    amount: own ? Number(own.amount_paise ?? own.amount) : amount,
    subtitle: 'Paid by ' + name(payer),
    people: members.filter(m => participants.has(m.id)).map(m => m.name).join(' '),
    category: original.shared_expense_notes?.[0]?.category ?? original.category,
    accountId: original.split_funding?.[0]?.account_id ?? original.accountId };
}

export function deviceHistoryRows(items) {
  // Older personal entries lack timestamps. Reverse append order to break ties.
  return items.slice().reverse().flatMap(item => {
    if (item.claimedBy) return [];
    if (item.kind === 'personal') return [{ ...item, original: item, day: item.spentOn ?? deviceDate(item.createdAt) }];
    if (!item.members) return [];
    const group = item.self ? item : { ...item, self: item.members[0]?.id };
    return item.entries.map(entry => groupRow(group, entry, entry.kind !== 'expense'));
  }).sort(newestFirst);
}

// Membership alone doesn't imply participation in every bill of a group.
export function personHistory(rows, person) {
  if (!person) return rows;
  const members = new Map(person.ledgers.map(({ group, member }) => [group.id, member]));
  return rows.filter(({ original, group, repayment }) => {
    const id = members.get(group?.id);
    if (!id) return false;
    if (repayment) return (original.from_member_id ?? original.from) === id || (original.to_member_id ?? original.to) === id;
    return (original.payer_id ?? original.payer) === id ||
      (original.expense_shares ?? original.shares).some(s => (s.member_id ?? s.member) === id);
  });
}

export function filterHistory(rows, { query = '', type, start, end, category, account }) {
  const term = query.trim().toLowerCase();
  const units = parseMoney(term.replace(/^₹\s*/, '').replaceAll(',', ''));
  return rows.filter(row => {
    if (type && type !== (row.repayment ? 'Repayments' : row.shared ? 'Splits' : 'Personal')) return false;
    if ((start && row.day < start) || (end && row.day > end)) return false;
    if (category && (row.repayment || (categoryKey(row.category) ?? '-') !== category)) return false;
    if (account && (row.accountId ?? '-') !== account) return false;
    if (!term) return true;
    if (Number.isSafeInteger(units)) {
      return units === row.amount || (row.shared && units === Number(row.original.amount_paise ?? row.original.amount));
    }
    return [row.description, row.group?.name, row.people, row.subtitle, row.repayment ? '' : categoryLabel(row.category)]
      .some(text => text?.toLowerCase().includes(term));
  });
}

const groupFields = 'group_id,groups(name,kind,created_by,group_members(id,user_id,display_name))';
const common = 'id,amount_paise,created_at';
const spend = common + ',description,spent_on,updated_at,spend_photos(ready_at)';
const fields = {
  personal_expenses: spend + ',category,payment_medium,mood,account_id',
  expenses: spend + ',' + groupFields + ',payer_id,expense_shares(member_id,amount_paise),shared_expense_notes(category,payment_medium,mood),split_funding(account_id)',
  repayments: common + ',' + groupFields + ',from_member_id,to_member_id,repayment_funding(account_id)',
};

function cloudRow(entry, userId) {
  if (!entry.group_id) return { ...personalRow(entry), accountId: entry.account_id };
  const { name, created_by, group_members } = entry.groups;
  const members = group_members.map(m => ({ ...m, name: m.display_name }));
  const group = { id: entry.group_id, name, kind: entry.groups.kind, creator: created_by, members, self: members.find(m => m.user_id === userId)?.id };
  return groupRow(group, entry, !!entry.from_member_id);
}

// Each source is independently ordered and paged. Keep unconsumed items for
// the next merge, including entries from a day spanning multiple pages.
export async function historyPage(client, userId, cursor = {}, signal, { type, start, end, splitsOnly, groupId } = {}) {
  const source = { Personal: 'personal_expenses', Splits: 'expenses', Repayments: 'repayments' }[type];
  const tables = (source ? [source] : Object.keys(fields)).filter(table =>
    !(splitsOnly || groupId) || table !== 'personal_expenses');
  const streams = await Promise.all(tables.map(async table => {
    const prior = cursor[table] ?? { offset: 0, rows: [], done: false };
    if (prior.done || prior.rows.length >= historyPageSize) return [table, prior];
    let query = client.from(table).select(fields[table]);
    if (groupId) query = query.eq('group_id', groupId);
    if (table === 'personal_expenses') query = query.eq('owner_id', userId);
    if (table === 'expenses') query = query.eq('shared_expense_notes.owner_id', userId).eq('split_funding.owner_id', userId);
    if (table === 'repayments') query = query.eq('repayment_funding.owner_id', userId);
    if (table === 'repayments') {
      // Payments use a timestamp instead of a spend day. Use local midnight
      // on both sides of the range so that DST changes cannot lose a payment.
      if (start) query = query.gte('created_at', new Date(start + 'T00:00:00').toISOString());
      if (end) {
        const next = new Date(end + 'T00:00:00');
        next.setDate(next.getDate() + 1);
        query = query.lt('created_at', next.toISOString());
      }
    } else {
      if (start) query = query.gte('spent_on', start);
      if (end) query = query.lte('spent_on', end);
      query = query.order('spent_on', { ascending: false });
    }
    query = query.order('created_at', { ascending: false }).order('id', { ascending: false });
    if (table !== 'personal_expenses') query = query.order('group_id', { ascending: false });
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query.range(prior.offset, prior.offset + historyPageSize - 1);
    if (error) throw error;
    return [table, { offset: prior.offset + data.length, done: data.length < historyPageSize,
      rows: [...prior.rows, ...data.map(entry => cloudRow(entry, userId))] }];
  }));
  const rows = streams.flatMap(([, value]) => value.rows).sort(newestFirst).slice(0, historyPageSize);
  const used = new Set(rows);
  const next = {};
  let more = false;
  for (const [table, page] of streams) {
    const rest = page.rows.filter(row => !used.has(row));
    next[table] = { ...page, rows: rest };
    if (rest.length || !page.done) more = true;
  }
  return { rows, cursor: more ? next : null };
}
