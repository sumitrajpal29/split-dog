import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceHistoryRows, filterHistory, historyPage, historyPageSize } from './historyFilters.js';

const lunch = { id: 'a', kind: 'personal', description: 'Swiggy', amount: 50000, category: 'eating_out',
  accountId: 'bank', spentOn: '2026-04-05' };
const ride = { id: 'r', kind: 'expense', description: 'Taxi', spentOn: '2026-04-07', amount: 120050,
  payer: 'ravi', shares: [{ member: 'me', amount: 45050 }, { member: 'ravi', amount: 75000 }] };
const payment = { id: 'p', kind: 'payment', createdAt: new Date(2026, 3, 8, 12).getTime(),
  amount: 45050, from: 'me', to: 'ravi' };
const group = { id: 'g', name: 'Goa trip', self: 'me', members: [
  { id: 'ravi', name: 'Ravi' }, { id: 'me', name: 'Meera' }, { id: 'jay', name: 'Jay' }],
  entries: [ride, payment] };

test('history keeps original edit targets and labels repayments separately from spending', () => {
  const rows = deviceHistoryRows([lunch, group, { ...lunch, claimedBy: 'other' }, { kind: 'invitation' }]);
  assert.deepEqual(rows.map(r => r.day), ['2026-04-08', '2026-04-07', '2026-04-05']);
  assert.equal(rows[0].repayment, true);
  assert.equal(rows[0].subtitle, 'You → Ravi · Goa trip');
  assert.equal(rows[1].amount, 45050);
  assert.equal(rows[1].original, ride);
  assert.equal(rows[1].group, group);
  assert.equal(rows[2].original, lunch);
  const excluded = deviceHistoryRows([{ ...group, self: 'jay' }])[1];
  assert.equal(excluded.groupTotal, true);
  assert.equal(excluded.amount, 120050);
});

test('search finds descriptions, groups, participants, exact amounts and category names', () => {
  const rows = deviceHistoryRows([lunch, group]);
  const find = query => filterHistory(rows, { query }).map(row => row.original.id);
  for (const query of ['swigg', 'Eating out', '₹500', '500.00']) assert.deepEqual(find(query), ['a']);
  for (const query of ['Goa', ' Ravi ', '450.50']) assert.deepEqual(find(query), ['p', 'r']);
  assert.deepEqual(find('₹1,200.50'), ['r']);
  assert.deepEqual(find('Jay'), []);
  assert.deepEqual(find('50'), []);
});

test('timeline filters combine inclusive dates, account, category and transaction type', () => {
  const rows = deviceHistoryRows([lunch, group]);
  const find = filters => filterHistory(rows, filters).map(row => row.original.id);
  assert.deepEqual(find({ start: '2026-04-05', end: '2026-04-07' }), ['r','a']);
  assert.deepEqual(find({ type: 'Splits', account: '-' }), ['r']);
  assert.deepEqual(find({ type: 'Personal', category: 'eating_out', account: 'bank' }), ['a']);
  assert.deepEqual(find({ type: 'Repayments', start: '2026-04-08' }), ['p']);
  assert.deepEqual(find({ category: '-' }), ['r']);
  assert.deepEqual(find({ query: 'Ravi', account: 'bank' }), []);
});

test('cloud pages merge same-day transactions in order without dropping carried-over rows', async () => {
  const data = { personal_expenses: [], expenses: [], repayments: [] };
  const groups = { name: 'Trip', created_by: 'u', group_members: [
    { id: 'me', user_id: 'u', display_name: 'Sam' }, { id: 'ravi', display_name: 'Ravi' }] };
  const count = historyPageSize * 4 + 2;
  for (let i = 0; i < count; i++) {
    const entry = { id: String(i), spent_on: '2026-04-08', amount_paise: '5000', description: 'Tea',
      created_at: new Date(2026, 3, 8, 12, 0, -i).toISOString() };
    if (i % 3 === 0) data.personal_expenses.push({ ...entry, account_id: 'bank' });
    if (i % 3 === 1) data.expenses.push({ ...entry, groups, group_id: 'g', payer_id: 'ravi',
      shared_expense_notes: [{ category: 'food' }], expense_shares: [{ member_id: 'me', amount_paise: '2500' }] });
    if (i % 3 === 2) data.repayments.push({ ...entry, groups, group_id: 'g', from_member_id: 'me',
      to_member_id: 'ravi', repayment_funding: [{ account_id: 'cash' }] });
  }
  const client = { from(table) {
    const filters = {};
    return {
      select() { return this; }, order() { return this; },
      eq(field, id) { filters[field] = id; return this; },
      range(start, end) {
        assert.equal(end - start + 1, historyPageSize);
        if (table === 'personal_expenses') assert.equal(filters.owner_id, 'u');
        if (table === 'expenses') assert.deepEqual(filters, { 'shared_expense_notes.owner_id': 'u', 'split_funding.owner_id': 'u' });
        if (table === 'repayments') assert.equal(filters['repayment_funding.owner_id'], 'u');
        return { data: data[table].slice(start, end + 1) };
      },
    };
  } };
  const rows = [];
  let cursor;
  do {
    const page = await historyPage(client, 'u', cursor);
    rows.push(...page.rows);
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual(rows.map(r => r.original.id), Array.from({ length: count }, (_, i) => String(i)));
  assert.equal(rows[0].accountId, 'bank');
  assert.equal(rows[1].category, 'food');
  assert.equal(rows[1].amount, 2500);
  assert.equal(rows[2].repayment, true);
  assert.equal(rows[2].accountId, 'cash');
});

test('date and type filters bound cloud reads and use local midnight for repayments', async () => {
  const calls = [];
  const client = { from(table) {
    calls.push(table);
    return {
      select() { return this; }, eq() { return this; }, order() { return this; },
      gte(...args) { calls.push(args); return this; }, lt(...args) { calls.push(args); return this; },
      lte(...args) { calls.push(args); return this; }, range() { return { data: [] }; },
    };
  } };
  const filter = { start: '2026-03-08', end: '2026-03-08' };
  await historyPage(client, 'u', {}, undefined, { ...filter, type: 'Repayments' });
  await historyPage(client, 'u', {}, undefined, { ...filter, type: 'Personal' });
  assert.deepEqual(calls, ['repayments', ['created_at', new Date(2026, 2, 8).toISOString()],
    ['created_at', new Date(2026, 2, 9).toISOString()], 'personal_expenses',
    ['spent_on', filter.start], ['spent_on', filter.end]]);
});
