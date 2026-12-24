import { newestSpendFirst, personalRow, shareRow, spendingPageSize } from './spending.js';
import { parseMoney } from './ledger.js';

const pageSize = 30;
const personalFields = 'id,description,amount_paise,spent_on,created_at,updated_at,category,payment_medium,mood,account_id';
const groupFields = 'id,payer_id,description,amount_paise,spent_on,split_method,created_at,updated_at,expense_shares(member_id,amount_paise,percentage_basis_points)';
const repaymentFields = 'id,from_member_id,to_member_id,amount_paise,created_at';

async function dataFrom(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

async function page(query, sortColumn, cursor) {
  if (cursor) {
    const date = cursor[sortColumn];
    query = query.or(`${sortColumn}.lt.${date},and(${sortColumn}.eq.${date},id.lt.${cursor.id})`);
  }
  const rows = await dataFrom(query.order(sortColumn, { ascending: false })
    .order('id', { ascending: false }).limit(pageSize + 1));
  const items = rows.slice(0, pageSize);
  return { items, nextCursor: rows.length > pageSize ? items.at(-1) : null };
}

export function listPersonalExpenses(client, userId, cursor) {
  return page(client.from('personal_expenses').select(personalFields + ',spend_photos(ready_at)').eq('owner_id', userId),
    'spent_on', cursor);
}

export function listRecentSpends(client, userId) {
  return dataFrom(client.from('personal_expenses').select('description,amount_paise,category,mood,payment_medium,account_id')
    .eq('owner_id', userId).order('created_at', { ascending: false })
    .order('id', { ascending: false }).limit(pageSize));
}

// Each source has its own cursor. Keep unconsumed rows for the next merge,
// even when a single day spans multiple pages or a newer spend arrives.
export async function spendingPage(client, userId, cursor = {}, { day, signal } = {}) {
  async function load(shared, prior = { rows: [] }) {
    if (prior.done || prior.rows.length >= spendingPageSize) return prior;
    let query = shared ? client.from('expenses')
      .select('id,description,group_id,spent_on,created_at,updated_at,amount_paise,groups(name,created_by,kind),spend_photos(ready_at),shared_expense_notes(category,payment_medium,mood),expense_shares!inner(amount_paise,group_members!inner(user_id))')
      .eq('expense_shares.group_members.user_id', userId).gt('expense_shares.amount_paise', 0)
      .eq('shared_expense_notes.owner_id', userId)
      : client.from('personal_expenses').select(personalFields + ',spend_photos(ready_at)').eq('owner_id', userId);
    if (day) query = query.eq('spent_on', day);
    const keys = ['spent_on', 'created_at', 'id'];
    if (shared) keys.push('group_id');
    for (const key of keys) query = query.order(key, { ascending: false });
    if (prior.last) {
      // Strict lexicographic comparison with the same tie breakers as ORDER BY.
      const before = keys.map((key, i) => {
        const equal = keys.slice(0, i).map(k => k + '.eq.' + prior.last[k]);
        const less = key + '.lt.' + prior.last[key];
        return i ? 'and(' + [...equal, less].join(',') + ')' : less;
      });
      query = query.or(before.join(','));
    }
    if (signal) query = query.abortSignal(signal);
    const batch = await dataFrom(query.limit(spendingPageSize + 1));
    const entries = batch.slice(0, spendingPageSize);
    return { rows: prior.rows.concat(entries.map(shared ? shareRow : personalRow)),
      last: entries.at(-1), done: batch.length <= spendingPageSize };
  }
  const [personal, shared] = await Promise.all([load(false, cursor.personal), load(true, cursor.shared)]);
  const rows = personal.rows.concat(shared.rows).sort(newestSpendFirst).slice(0, spendingPageSize);
  const used = new Set(rows);
  const remaining = source => ({ ...source, rows: source.rows.filter(row => !used.has(row)) });
  const next = { personal: remaining(personal), shared: remaining(shared) };
  return { rows, cursor: Object.values(next).some(source => source.rows.length || !source.done) ? next : null };
}

// The feed contains only the viewer's share. Editing needs every participant.
export async function splitForEdit(client, group, original) {
  const [entry, members] = await Promise.all([
    dataFrom(client.from('expenses').select(groupFields + ',shared_expense_notes(category,payment_medium,mood),split_funding(account_id)').eq('group_id', group.id).eq('id', original.id).single()),
    dataFrom(client.from('group_members').select('id,user_id,display_name').eq('group_id', group.id)),
  ]);
  return { entry, group: { ...group, members: members.map(m => ({ ...m, name: m.display_name })) } };
}

export function listGroups(client) {
  return dataFrom(client.from('groups').select('id,name,currency,kind,created_by,group_members(id,user_id,display_name)')
    .order('name').order('id'));
}

export function listGroupExpenses(client, groupId, cursor) {
  return page(client.from('expenses').select(groupFields + ',spend_photos(ready_at),shared_expense_notes(category,payment_medium,mood),split_funding(account_id)').eq('group_id', groupId), 'spent_on', cursor);
}

export function listRepayments(client, groupId, cursor) {
  return page(client.from('repayments').select(repaymentFields).eq('group_id', groupId),
    'created_at', cursor);
}

export function readGroupBalances(client, groupId) {
  return dataFrom(client.rpc('group_balances', { p_group_id: groupId }));
}

export async function savePersonalExpense(client, userId, expense) {
  const { id, description, amount, spentOn, updatedAt } = expense;
  const fields = { description, amount_paise: amount, spent_on: spentOn };
  for (const [key, column] of [
    ['category', 'category'],
    ['paymentMedium', 'payment_medium'],
    ['accountId', 'account_id'],
    ['mood', 'mood'],
  ]) {
    if (expense[key] !== undefined) fields[column] = expense[key];
  }
  const table = client.from('personal_expenses');
  if (updatedAt) {
    return dataFrom(table.update(fields).eq('owner_id', userId).eq('id', id)
      .eq('updated_at', updatedAt).select(personalFields).single());
  }

  // Ignore duplicate create retries and read back the row if the first request committed.
  const created = await dataFrom(table.upsert({ id, ...fields }, { onConflict: 'id', ignoreDuplicates: true })
    .select(personalFields).maybeSingle());
  return created ?? dataFrom(client.from('personal_expenses').select(personalFields)
    .eq('owner_id', userId).eq('id', id).single());
}

export function saveGroupExpense(client, groupId, expense) {
  return dataFrom(client.rpc('save_group_expense', {
    p_group_id: groupId,
    p_id: expense.id,
    p_payer_id: expense.payer,
    p_description: expense.description,
    p_amount_paise: expense.amount,
    p_split_method: expense.mode.toLowerCase(),
    p_spent_on: expense.spentOn,
    p_expected_updated_at: expense.updatedAt ?? null,
    p_shares: expense.shares.map(share => ({
      member_id: share.member,
      amount_paise: share.amount,
      percentage_basis_points: expense.mode === 'Percent' ? parseMoney(expense.values[share.member]) : null,
    })),
  }));
}

export function watchLedger(client, { userId, groupId }, refresh, onStatus) {
  const topic = groupId ? `split-dog:group:${groupId}` : `split-dog:personal:${userId}`;
  let active = true;
  let timer;
  function scheduleRefresh() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (active) refresh(); }, 100);
  }
  const channel = client.channel(topic, { config: { private: true } })
    .on('broadcast', { event: 'ledger_changed' }, scheduleRefresh)
    .subscribe((status, error) => {
      if (!active) return;
      if (status === 'SUBSCRIBED') scheduleRefresh();
      onStatus?.(status, error);
    });
  return () => {
    active = false;
    clearTimeout(timer);
    void client.removeChannel(channel);
  };
}

export function readMonthlyRecap(client, month) {
  return dataFrom(client.rpc('my_monthly_recap', { p_month: month }));
}

export function deletePersonalExpense(client, userId, entry) {
  return dataFrom(client.from('personal_expenses').delete().eq('owner_id', userId)
    .eq('id', entry.id).eq('updated_at', entry.updated_at).select('id').single());
}

export function deleteGroupExpense(client, groupId, entry) {
  return dataFrom(client.rpc('delete_group_expense', {
    p_group: groupId, p_id: entry.id, p_version: entry.updated_at,
  }));
}

export function splitHistory(client, before, groupId) {
  let query = client.from('split_history').select('*,groups(name)').order('id', { ascending: false }).limit(30);
  if (groupId) query = query.eq('group_id', groupId);
  if (before) query = query.lt('id', before);
  return dataFrom(query);
}

export async function categoryExpenses(client, userId, { start, end }, category) {
  async function collect(query, date = 'spent_on') {
    const rows = [];
    let cursor = null;
    do {
      const result = await page(query().gte(date, start).lte(date, end), date, cursor);
      rows.push(...result.items);
      cursor = result.nextCursor;
    } while (cursor);
    return rows;
  }
  const [personal, shared, charges] = await Promise.all([
    collect(() => {
      const query = client.from('personal_expenses').select(personalFields + ',spend_photos(ready_at)')
        .eq('owner_id', userId);
      return category == null ? query.is('category', null) : query.eq('category', category);
    }),
    collect(() => client.from('expenses')
      .select('id,description,spent_on,updated_at,amount_paise,group_id,groups(name,created_by,kind),spend_photos(ready_at),expense_shares!inner(amount_paise,group_members!inner(user_id)),shared_expense_notes(category,payment_medium,mood)')
      .eq('expense_shares.group_members.user_id', userId)
      .eq('shared_expense_notes.owner_id', userId)),
    category === 'loan_charges' ? collect(() => client.from('loan_installments')
      .select('id,paid_on,charges_paise').eq('owner_id', userId).gt('charges_paise', 0), 'paid_on') : [],
  ]);
  return [
    ...personal.map(personalRow),
    ...shared.filter(e => (e.shared_expense_notes[0]?.category ?? null) === category)
      .map(shareRow).filter(e => e.amount > 0),
    ...charges.map(e => ({ id: 'loan-' + e.id, day: e.paid_on, description: 'Loan charges', category, amount: Number(e.charges_paise) })),
  ];
}

export function savePrivateDetails(client, userId, groupId, expenseId, details) {
  const key = { owner_id: userId, group_id: groupId, expense_id: expenseId };
  const notes = client.from('shared_expense_notes');
  if (!details.category && !details.paymentMedium && !details.mood) {
    return dataFrom(notes.delete().match(key));
  }
  return dataFrom(notes.upsert({ ...key, category: details.category,
    payment_medium: details.paymentMedium, mood: details.mood }));
}

export function convertPurchase(client, original, entry, groupId, members, self, details, account) {
  return dataFrom(client.rpc(!groupId && members.some(m => m.personId) ? 'convert_direct_split' : 'convert_personal_expense', {
    p_id: original.id, p_version: original.updated_at,
    p_split: {
      ...details, group_id: groupId, self, payer_id: entry.payer, description: entry.description,
      amount: entry.amount, day: entry.spentOn, method: entry.mode.toLowerCase(),
      account_id: entry.payer === self ? account : null,
      members: groupId ? null : members.map(m => ({ id: m.id, display_name: m.name, ...(m.personId && { person_id: m.personId }) })),
      shares: entry.shares.map(s => ({ member_id: s.member, amount_paise: s.amount,
        percentage_basis_points: entry.mode === 'Percent' ? parseMoney(entry.values[s.member]) : null })),
    },
  }));
}
