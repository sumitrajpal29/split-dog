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
  return page(client.from('personal_expenses').select(personalFields).eq('owner_id', userId),
    'spent_on', cursor);
}

export async function spendingPage(client, userId, before) {
  const personal = () => client.from('personal_expenses').select(personalFields).eq('owner_id', userId);
  const shared = () => client.from('expenses')
    .select('id,description,group_id,spent_on,updated_at,amount_paise,groups(name,created_by),shared_expense_notes(category),expense_shares!inner(amount_paise,group_members!inner(user_id))')
    .eq('expense_shares.group_members.user_id', userId).gt('expense_shares.amount_paise', 0)
    .eq('shared_expense_notes.owner_id', userId);

  // Stop both streams at the same date. Finish that day before offering older entries.
  function read(source, offset = 0) {
    const query = source().order('spent_on', { ascending: false }).order('id');
    if (source === shared) query.order('group_id');
    if (before) query.lt('spent_on', before);
    return dataFrom(query.range(offset, offset + pageSize));
  }
  const [personalRows, sharedRows] = await Promise.all([read(personal), read(shared)]);
  const boundary = [personalRows, sharedRows].filter(rows => rows.length > pageSize)
    .map(rows => rows[pageSize - 1].spent_on).sort().at(-1);
  async function complete(source, rows) {
    if (!boundary) return rows;
    let batch = rows;
    while (batch[pageSize]?.spent_on === boundary) {
      batch = await read(source, rows.length);
      rows.push(...batch);
    }
    return rows.filter(row => row.spent_on >= boundary);
  }
  const [entries, splits] = await Promise.all([complete(personal, personalRows), complete(shared, sharedRows)]);
  const more = entries.length < personalRows.length || splits.length < sharedRows.length;
  return {
    rows: [
      ...entries.map(original => ({ original, id: original.id, description: original.description,
        day: original.spent_on, category: original.category, amount: Number(original.amount_paise) })),
      ...splits.map(original => ({ original, id: original.id, description: original.description,
        day: original.spent_on, shared: true, category: original.shared_expense_notes[0]?.category,
        group: { id: original.group_id, name: original.groups.name, creator: original.groups.created_by, members: [] },
        amount: Number(original.expense_shares[0].amount_paise) })),
    ],
    before: more ? boundary : null,
  };
}

// The feed contains only the viewer's share. Editing needs every participant.
export async function splitForEdit(client, group, original) {
  const [entry, members] = await Promise.all([
    dataFrom(client.from('expenses').select(groupFields).eq('group_id', group.id).eq('id', original.id).single()),
    dataFrom(client.from('group_members').select('id,user_id,display_name').eq('group_id', group.id)),
  ]);
  return { entry, group: { ...group, members: members.map(m => ({ ...m, name: m.display_name })) } };
}

export function listGroups(client) {
  return dataFrom(client.from('groups').select('id,name,currency,kind,created_by,group_members(id,user_id,display_name)')
    .order('name').order('id'));
}

export function listGroupExpenses(client, groupId, cursor) {
  return page(client.from('expenses').select(groupFields).eq('group_id', groupId), 'spent_on', cursor);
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

export function splitHistory(client, before) {
  let query = client.from('split_history').select('*,groups(name)').order('id', { ascending: false }).limit(30);
  if (before) query = query.lt('id', before);
  return dataFrom(query);
}

// Fetch the selected month's entries only when a category is opened.
export async function categoryExpenses(client, userId, month, category) {
  const [year, number] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  async function collect(query, date = 'spent_on') {
    const rows = [];
    let cursor = null;
    do {
      const result = await page(query().gte(date, month + '-01').lt(date, next), date, cursor);
      rows.push(...result.items);
      cursor = result.nextCursor;
    } while (cursor);
    return rows;
  }
  const [personal, shared, charges] = await Promise.all([
    collect(() => {
      const query = client.from('personal_expenses').select('id,description,spent_on,amount_paise')
        .eq('owner_id', userId);
      return category == null ? query.is('category', null) : query.eq('category', category);
    }),
    collect(() => client.from('expenses')
      .select('id,description,spent_on,expense_shares!inner(amount_paise,group_members!inner(user_id)),shared_expense_notes(category)')
      .eq('expense_shares.group_members.user_id', userId)
      .eq('shared_expense_notes.owner_id', userId)),
    category === 'loan_charges' ? collect(() => client.from('loan_installments')
      .select('id,paid_on,charges_paise').eq('owner_id', userId).gt('charges_paise', 0), 'paid_on') : [],
  ]);
  return [
    ...personal.map(e => ({ ...e, day: e.spent_on, amount: Number(e.amount_paise) })),
    ...shared.filter(e => (e.shared_expense_notes[0]?.category ?? null) === category)
      .map(e => ({ id: e.id, day: e.spent_on, description: e.description, shared: true,
        amount: Number(e.expense_shares[0].amount_paise) })).filter(e => e.amount > 0),
    ...charges.map(e => ({ id: 'loan-' + e.id, day: e.paid_on, description: 'Loan charges', amount: Number(e.charges_paise) })),
  ];
}
