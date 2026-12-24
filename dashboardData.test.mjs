import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceTotals, cloudDashboard, cloudInsight, guestDashboard, memberBalance, memberships, recurringSpend } from './dashboardData.js';

const expense = (day, amount, description = 'Tea') => ({ day, amount, description, category: 'food' });

test('guest home counts only own shares and separates debts across groups from monthly spending', () => {
  const personal = { kind: 'personal', id: 'p', spentOn: '2026-03-02', amount: 8100, description: 'Lunch' };
  const group = {
    id: 's', self: 'me', members: [{ id: 'other' }, { id: 'me' }], entries: [
      { kind: 'expense', id: 'e', payer: 'me', amount: 30000, spentOn: '2026-03-01',
        shares: [{ member: 'me', amount: 10000 }, { member: 'other', amount: 20000 }] },
      { kind: 'payment', from: 'other', to: 'me', amount: 5000 },
    ],
  };
  const owe = { ...group, id: 'o', entries: [{ ...group.entries[0], payer: 'other', spentOn: '2026-02-01' }] };
  const rows = [personal, group, owe, { ...personal, claimedBy: 'elsewhere' }, { ...group, claimedBy: 'elsewhere' }];
  const home = guestDashboard(rows, '2026-03', '2026-03-21');
  assert.equal(home.total, 18100);
  assert.equal(home.share, 10000);
  assert.equal(home.personal, 8100);
  assert.equal(home.owed, 15000);
  assert.equal(home.owe, 10000);
  assert.equal(home.budget, null);
  assert.deepEqual(home.recent, []);
  assert.match(home.insight, /₹81 more/);
  const march = guestDashboard(rows, '2026-02', '2026-03-02');
  assert.deepEqual(march.recent.map(r => r.original), [personal]);
  const split = guestDashboard(rows, '2026-03', '2026-03-01').recent;
  assert.equal(split.length, 1);
  assert.equal(split[0].group, group);
  assert.equal(split[0].amount, 10000);
});

test('Home only shows today, newest first, with a bounded list on busy days', () => {
  const items = Array.from({ length: 35 }, (_, i) => ({
    kind: 'personal', id: i, createdAt: i, amount: 100, spentOn: '2026-04-12',
  }));
  const data = guestDashboard([...items, { ...items[0], spentOn: '2026-04-13' }], '2026-04', '2026-04-12');
  assert.equal(data.recent.length, 30);
  assert.equal(data.recent[0].id, 34);
  assert.equal(data.moreToday, true);
  assert.equal(data.total, 3600);
});

test('current month comparison uses equal elapsed days and ignores future-dated entries', () => {
  const rows = [['2024-02-29', 800], ['2024-03-29', 200], ['2024-03-30', 150], ['2024-03-31', 200]]
    .map(([spentOn, amount]) => ({ kind: 'personal', spentOn, amount }));
  const march = guestDashboard(rows, '2024-03', '2024-03-30');
  assert.equal(march.total, 550);
  assert.equal(march.insight, '₹6 less than the previous month over the first 29 days.');
  assert.equal(guestDashboard(rows, '2024-03', '2024-04-01').insight, '₹2.5 less than the previous month.');
  assert.equal(guestDashboard([], '2024-03', '2024-03-30').insight, null);
});

test('recurring suggestions require two matching consecutive bills and reuse the latest private purchase details', () => {
  const bills = [expense('2025-11-05', 52000, 'Internet'),
    { ...expense('2025-12-04', 52000, 'internet'), mood: 'happy', accountId: 'bank', paymentMedium: 'upi' }];
  assert.deepEqual(recurringSpend(bills, '2026-01-03'), { description: 'internet', amount: 52000, category: 'food', mood: 'happy', accountId: 'bank', paymentMedium: 'upi' });
  assert.equal(recurringSpend([...bills, expense('2026-01-02', 51000, 'Internet')], '2026-01-03'), null);
  assert.equal(recurringSpend([...bills, bills[0]], '2026-01-03'), null);
  assert.equal(recurringSpend([bills[0], { ...bills[1], shared: true }], '2026-01-03'), null);
  assert.equal(recurringSpend([bills[0], { ...bills[1], amount: 1 }], '2026-01-03'), null);
});

function mockClient(tables, rpc) {
  const calls = [];
  function from(table) {
    const call = { table, filters: {}, order: [] };
    calls.push(call);
    return {
      select() { return this; },
      order(key) { call.order.push(key); return this; },
      eq(key, value) { call.filters[key] = value; return this; },
      gt(key, value) { call.filters[key] = value; return this; },
      gte(key, value) { call.start = value; return this; },
      lte(key, value) { call.end = value; return this; },
      limit(n) { call.limit = n; return { data: tables[table].filter(row => !call.filters.spent_on || row.spent_on === call.filters.spent_on).slice(0, n) }; },
      range(a, b) { return { data: tables[table].slice(a, b + 1) }; },
    };
  }
  return { from, calls, rpc };
}

test('signed-in summary uses whole-month recap and scoped recent data, and only counts actual fees as loan charges', async () => {
  const client = mockClient({
    personal_expenses: [{ id: 'p', amount_paise: '100', spent_on: '2026-03-01' }],
    expenses: [{ id: 'e', group_id: 'g', amount_paise: '5000', spent_on: '2026-03-11', groups: { name: 'Trip' },
      expense_shares: [{ amount_paise: '1000' }], shared_expense_notes: [{ category: 'food' }] }],
    loan_installments: [{ charges_paise: '150' }],
  }, (name, params) => {
    assert.equal(name, 'my_monthly_recap');
    assert.equal(params.p_month, '2026-03-01');
    return { data: { spending_paise: '1850', opening_paise: '500', income_paise: '4000',
      categories: [{ category: 'food', amount_paise: '1100', split_paise: '1000' },
        { category: 'loan_charges', amount_paise: '750', split_paise: '0' }] } };
  });
  const data = await cloudDashboard(client, 'me', '2026-03', '2026-03-11');
  assert.equal(data.total, 1850);
  assert.equal(data.personal, 700);
  assert.equal(data.charges, 150);
  assert.equal(data.share, 1000);
  assert.equal(data.budget, 4500);
  assert.equal(data.recent[0].amount, 1000);
  assert.equal(data.recent[0].original.amount_paise, '5000');
  assert.equal(client.calls[0].filters.owner_id, 'me');
  assert.equal(client.calls[1].filters['expense_shares.group_members.user_id'], 'me');
  assert.equal(client.calls[1].filters['shared_expense_notes.owner_id'], 'me');
  assert.equal(data.recent.length, 1);
  assert.equal(client.calls[0].filters.spent_on, '2026-03-11');
  assert.equal(client.calls[1].filters.spent_on, '2026-03-11');
  assert.equal(client.calls[1].limit, 31);
  assert.equal(client.calls[2].limit, 120);
  assert.equal(client.calls[2].filters.owner_id, 'me');
  assert.equal(client.calls[3].start, '2026-03-01');
  assert.equal(client.calls[3].end, '2026-03-31');
});

test('insight queries use matching ranges and never compare against an empty period', async () => {
  const client = mockClient({}, (name, { p_start, p_end }) => {
    assert.equal(name, 'spending_by_category');
    assert.equal(p_start.slice(-2), '01');
    assert.equal(p_end.slice(-2), '15');
    return { data: [{ amount_paise: p_start.startsWith('2026-01') ? '101' : '105' }] };
  });
  assert.equal(await cloudInsight(client, '2026-01', '2026-01-15', 101),
    '₹0.04 less than the previous month over the first 15 days.');
  assert.equal(await cloudInsight(client, '2026-01', '2026-01-15', 0), null);
});

test('membership pagination and balance requests are scoped to the owner and their member ID', async () => {
  const records = Array.from({ length: 101 }, (_, i) => ({ id: 'me' + i, group_id: 'g' + i }));
  const client = mockClient({ group_members: records }, (name, params) => ({
    eq(key, id) {
      assert.equal(name, 'group_balances');
      assert.equal(params.p_group_id, 'g100');
      assert.equal(key, 'member_id');
      assert.equal(id, 'me100');
      return { data: [{ balance_paise: '-750' }] };
    },
  }));
  assert.equal((await memberships(client, 'owner')).length, 101);
  assert.equal(client.calls.length, 2);
  assert.ok(client.calls.every(call => call.filters.user_id === 'owner'));
  const debt = await memberBalance(client, records[100]);
  assert.deepEqual(balanceTotals([debt, 50, -10, 0]), { owed: 50, owe: 760 });
});
