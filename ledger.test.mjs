import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, previewSplit, splitAmount, balancesFor, suggestPayments } from './ledger.js';

test('parses decimal amounts without floating-point rounding', () => {
  assert.equal(parseMoney('12.30'), 1230);
  assert.ok(Number.isNaN(parseMoney('1.001')));
});

test('equal, exact, and percentage shares preserve the total', () => {
  const people = ['a', 'b', 'c'];
  assert.deepEqual(splitAmount(100, 'Equal', people, {}).map(s => s.amount), [34, 33, 33]);
  assert.deepEqual(splitAmount(101, 'Percent', people, { a: '20', b: '40', c: '40' }).map(s => s.amount), [20, 41, 40]);
  assert.deepEqual(splitAmount(101, 'Exact', people, { a: '0', b: '1', c: '0.01' }).map(s => s.amount), [0, 100, 1]);
  assert.throws(() => splitAmount(100, 'Exact', ['a'], { a: '2' }));
});

test('split confirmation requires every selected share, even when the others add up', () => {
  for (const method of ['Exact', 'Percent']) {
    const ids = ['a', 'b'];
    for (const b of [undefined, '', '   ', 'abc', '-1', '0.001']) {
      const values = { a: '100', b };
      assert.ok(previewSplit(10000, method, ids, values).error);
      assert.throws(() => splitAmount(10000, method, ids, values));
    }
    const parts = { a: '100', b: '0', excluded: '' };
    assert.deepEqual(previewSplit(10000, method, ids, parts).shares.map(s => s.amount), [10000, 0]);
    assert.ok(previewSplit(10000, method, [], {}).error);
  }
});

test('split confirmation checks exact paise and percentage points against the right total', () => {
  const ids = ['a', 'b'];
  const parts = { a: '33.33', b: '66.67' };
  assert.equal(previewSplit(10001, 'Exact', ids, parts).difference, 1);
  assert.equal(previewSplit(9999, 'Exact', ids, parts).difference, -1);
  assert.equal(previewSplit(9999, 'Percent', ids, { ...parts, b: '66.68' }).difference, -1);
  assert.equal(previewSplit(9999, 'Percent', ids, { ...parts, b: '66.66' }).difference, 1);
  assert.deepEqual(previewSplit(9999, 'Percent', ids, parts).shares, splitAmount(9999, 'Percent', ids, parts));
  assert.ok(previewSplit(NaN, 'Exact', ids, parts).error);
  for (const method of ['Percent', 'Equal']) {
    assert.equal(previewSplit(NaN, method, ids, parts).error, undefined);
    assert.throws(() => splitAmount(NaN, method, ids, parts));
  }
});

test('netted suggestions account for partial repayments', () => {
  const group = { members: ['a', 'b', 'c'].map(id => ({ id })), entries: [
    { kind: 'expense', amount: 120000, payer: 'a', shares: splitAmount(120000, 'Equal', ['a', 'b', 'c'], {}) },
    { kind: 'expense', amount: 60000, payer: 'b', shares: splitAmount(60000, 'Equal', ['a', 'b', 'c'], {}) },
    { kind: 'payment', from: 'c', to: 'a', amount: 25000 },
  ] };
  assert.deepEqual(balancesFor(group), { a: 35000, b: 0, c: -35000 });
  assert.deepEqual(suggestPayments(balancesFor(group)), [{ from: 'c', to: 'a', amount: 35000 }]);
});

import { categoryKey, categoryLabel, deviceCategories, suggestions } from './categories.js';

test('missing categories display as Others without assigning a category', () => {
  for (const value of [undefined, null, '', '  ']) {
    assert.equal(categoryLabel(value), 'Others');
    assert.equal(categoryKey(value), null);
  }
  assert.equal(categoryLabel('eating_out'), 'Eating out');
});

test('category chart groups personal spending and own shares once, including missing tags', () => {
  const day = '2026-06-02';
  assert.deepEqual(deviceCategories([
    { day, category: 'Eating Out', amount: 175 },
    { day, category: 'eating_out', amount: 51, shared: true },
    { day, amount: 30 },
    { day: '2026-05-31', amount: 40 },
  ], '2026-06'), [
    { category: 'eating_out', amount_paise: 226, split_paise: 51 },
    { category: null, amount_paise: 30, split_paise: 0 },
  ]);
});

test('suggestions include defaults, deduplicate and filter custom tags', () => {
  assert.equal(suggestions('', ['food']).filter(c => c.id === 'food').length, 1);
  assert.deepEqual(suggestions('Pet C', ['pet_care']), [{ id: 'pet_care', label: 'Pet care' }]);
  assert.deepEqual(suggestions('new category', []), []);
});

import { pressedSlice, pieSlices, sliceAt, visibleTabs } from './categories.js';
import { categoryExpenses } from './ledgerStore.js';

test('tab preferences keep a usable navigation bar', () => {
  assert.deepEqual(visibleTabs(['Personal']), ['Split']);
  assert.deepEqual(visibleTabs(['Split']), ['Personal']);
  assert.deepEqual(visibleTabs(['Personal', 'Split']), ['Personal', 'Split']);
  assert.deepEqual(visibleTabs(), ['Personal', 'Split']);
});

test('pie taps follow clockwise slices starting at noon', () => {
  const rows = [{ amount_paise: '75' }, { amount_paise: '25' }];
  const slices = pieSlices(rows, 100);
  assert.equal(slices[1].start, 270);
  assert.equal(sliceAt(slices, 0, -1), rows[0]);
  assert.equal(sliceAt(slices, -1, 1), rows[0]);
  assert.equal(sliceAt(slices, -1, -1), rows[1]);
  assert.equal(sliceAt(pieSlices([rows[0]], 75), -1, -1), rows[0]);
});

test('monthly detail includes only matching private notes and own shares, including untagged splits', async () => {
  const client = { from(table) {
    const data = table === 'expenses' ? [
      { id: 'a', shared_expense_notes: [], expense_shares: [{ amount_paise: 25 }] },
      { id: 'b', shared_expense_notes: [{ category: 'food' }], expense_shares: [{ amount_paise: 44 }] },
    ] : [];
    return {
      select() { return this; }, eq() { return this; }, is() { return this; },
      gte(_, day) { assert.equal(day, '2026-12-01'); return this; },
      lte(_, day) { assert.equal(day, '2026-12-31'); return this; },
      order() { return this; }, limit() { return { data }; },
    };
  } };
  const amounts = async key => (await categoryExpenses(client, 'me', { start: '2026-12-01', end: '2026-12-31' }, key)).map(row => row.amount);
  assert.deepEqual(await amounts(null), [25]);
  assert.deepEqual(await amounts('food'), [44]);
});

test('native presses and scaled web clicks open the same category directly', () => {
  const rows = ['food', null, 'rent', 'travel'].map(category => ({ category, amount_paise: 25 }));
  const slices = pieSlices(rows, 100);
  const bounds = { left: 30, top: 500, width: 300, height: 300 };
  [[150, 50], [150, 150], [50, 150], [50, 50]].forEach(([x, y], i) => {
    assert.equal(pressedSlice(slices, { locationX: x, locationY: y }, 100), rows[i]);
    assert.equal(pressedSlice(slices, { clientX: 30 + 1.5 * x, clientY: 500 + 1.5 * y }, 100, bounds), rows[i]);
  });
  assert.equal(pressedSlice(slices, { locationX: 0, locationY: 0 }, 100), undefined);
});

import { deviceSpending, spendingDays } from './spending.js';
import { spendingPage } from './ledgerStore.js';

test('device spending groups individual shares with personal entries by day', () => {
  const spend = { id: 'a', kind: 'expense', spentOn: '2026-02-12', category: 'food',
    description: 'Lunch', amount: 800, shares: [{ member: 'me', amount: 300 }] };
  const group = { id: 'g', name: 'Work', members: [{ id: 'other' }, { id: 'me' }], self: 'me',
    entries: [spend, { ...spend, id: 'b', spentOn: '2026-02-13' }, { kind: 'repayment' },
      { ...spend, shares: [{ member: 'other', amount: 800 }] }, { ...spend, shares: [{ member: 'me', amount: 0 }] }] };
  const personal = { kind: 'personal', id: 'p', amount: 150, spentOn: spend.spentOn };
  const days = spendingDays(deviceSpending([personal, group]));
  assert.deepEqual(days.map(([day, items]) => [day, items.length]), [['2026-02-13', 1], ['2026-02-12', 2]]);
  const row = days[1][1][1];
  assert.equal(row.group, group);
  assert.equal(row.original, spend);
  assert.equal(row.amount, 300);
  assert.equal(row.category, 'food');
});

test('spending pages stay bounded through a busy day and keep older splits and personal entries', async () => {
  const day = '2026-02-12';
  const older = '2026-02-11';
  const entries = Array.from({ length: 125 }, (_, i) => ({
    id: 'e' + i, spent_on: i < 119 ? day : older, created_at: new Date(2026, 1, 12, 12, 0, -i).toISOString(),
    amount_paise: 900, ...(i % 2 ? { group_id: 'g', groups: { name: 'Trips' },
      expense_shares: [{ amount_paise: '350' }], shared_expense_notes: [{ category: 'travel' }] } : {}),
  }));
  const client = { from(table) {
    const shared = table === 'expenses';
    const source = entries.filter(e => !!e.group_id === shared);
    let start = 0;
    const orders = [];
    return {
      select() { return this; },
      order(key, { ascending }) { assert.equal(ascending, false); orders.push(key); return this; },
      gt() { return this; }, eq() { return this; },
      or(filter) {
        const id = filter.match(/id\.lt\.(e[0-9]+)/)[1];
        start = source.findIndex(e => e.id === id) + 1;
        assert.ok(start);
        const prev = source[start - 1];
        assert.ok(filter.startsWith('spent_on.lt.' + prev.spent_on + ',and(spent_on.eq.' + prev.spent_on + ',created_at.lt.' + prev.created_at + ')'));
        if (shared) assert.ok(filter.endsWith('id.eq.' + id + ',group_id.lt.g)'));
        return this;
      },
      limit(n) {
        assert.equal(n, 31);
        assert.deepEqual(orders, ['spent_on', 'created_at', 'id', ...(shared ? ['group_id'] : [])]);
        return { data: source.slice(start, start + n) };
      },
    };
  } };
  const result = [];
  let cursor;
  do {
    const page = await spendingPage(client, 'me', cursor);
    assert.ok(page.rows.length <= 30);
    result.push(...page.rows);
    cursor = page.cursor;
    assert.ok(result.length <= entries.length);
  } while (cursor);
  assert.deepEqual(result.map(r => r.id), entries.map(e => e.id));
  assert.deepEqual(spendingDays(result).map(([day, rows]) => [day, rows.length]), [[day,119],[older,6]]);
  assert.equal(result[1].amount, 350);
  assert.equal(result[1].group.name, 'Trips');
  assert.equal(result[1].category, 'travel');
});

import { groupActivity, personalRow, shareRow } from './spending.js';
import { savePrivateDetails } from './ledgerStore.js';

test('expense tiles retain the edit target and distinguish the share from the full bill', () => {
  const original = { id: 'lunch', description: 'Lunch', amount_paise: '900', spent_on: '2026-02-12',
    group_id: 'g', groups: { name: 'Office' }, payer_id: 'u',
    expense_shares: [{ amount_paise: '300' }], shared_expense_notes: [{ category: 'food' }] };
  const share = shareRow(original);
  const [bill, repayment] = groupActivity(share.group, [original,
    { id: 'r', from_member_id: 'u', to_member_id: 'v', amount_paise: 300, created_at: '2026-02-12T12:00:00Z' }],
    id => id === 'u' ? 'Alex' : 'Kai');
  assert.equal(share.amount, 300);
  assert.equal(bill.amount, 900);
  assert.equal(bill.subtitle, 'Paid by Alex');
  assert.equal(bill.group.name, 'Office');
  assert.equal(bill.category, share.category);
  assert.equal(bill.original, share.original);
  assert.equal(repayment.repayment, true);
  assert.equal(repayment.subtitle, 'Alex → Kai');
  const purchase = { id: 'p', amount_paise: '100', category: 'food', updated_at: 'version' };
  assert.equal(personalRow(purchase).original, purchase);
});

test('private details update and clear only the signed-in member’s note', async () => {
  const writes = [];
  const client = { from(table) {
    assert.equal(table, 'shared_expense_notes');
    return {
      upsert(value) { writes.push(value); return { data: null }; },
      delete() { return { match(key) { writes.push(key); return { data: null }; } }; },
    };
  } };
  const key = { owner_id: 'me', group_id: 'g', expense_id: 'e' };
  await savePrivateDetails(client, 'me', 'g', 'e', { category: 'travel', paymentMedium: 'cash', mood: 'happy' });
  await savePrivateDetails(client, 'me', 'g', 'e', {});
  assert.deepEqual(writes, [{ ...key, category: 'travel', payment_medium: 'cash', mood: 'happy' }, key]);
});

import { deviceHistory, logChange, reverseGuestChange } from './history.js';

test('guest undo restores full entries, rejects stale actions and keeps repayments', () => {
  const group = { id: 'g', members: [{ id: 'u', name: 'Me' }] };
  const entry = { id: 'e', createdAt: 1, kind: 'expense', description: 'Tea', payer: 'u',
    amount: 100, shares: [{ member: 'u', amount: 100 }], mode: 'Percent', values: { u: '100' }, category: 'food' };
  const payment = { kind: 'payment', id: 'p' };
  group.entries = [entry, payment];
  group.history = logChange(group, null, entry);
  const [added] = deviceHistory(group);
  const edit = { ...entry, description: 'Coffee' };
  group.history = logChange(group, entry, edit);
  group.entries = [edit, payment];
  assert.throws(() => reverseGuestChange(group, added), /latest/);
  const restored = reverseGuestChange(group, deviceHistory(group)[0]);
  assert.deepEqual(restored.entries, [entry, payment]);
  const removed = reverseGuestChange({ ...group, history: [added.source], entries: [entry, payment] }, added);
  assert.deepEqual(removed.entries, [payment]);
  const [deleted] = deviceHistory(removed);
  const revived = reverseGuestChange(removed, deleted);
  assert.deepEqual(revived.entries, [entry, payment]);
  assert.throws(() => reverseGuestChange(revived, deleted), /latest/);
});

test('legacy device history links unique purchases and refuses ambiguous matches', () => {
  const entry = { id: 'a', kind: 'expense', payer: 'u', description: 'Taxi', amount: 100,
    mode: 'Equal', shares: [{ member: 'u', amount: 100 }] };
  const group = { id: 'g', members: [{ id: 'u', name: 'Me' }], entries: [entry] };
  const [{ current_entry }] = logChange(group, null, entry);
  group.history = [{ current_entry, action: 'added', previous: null }];
  assert.equal(deviceHistory(group)[0].expense_id, 'a');
  group.entries.push({ ...entry, id: 'b' });
  assert.equal(deviceHistory(group)[0].expense_id, undefined);
  assert.throws(() => reverseGuestChange(group, deviceHistory(group)[0]), /safely/);
});

import { periodRange, adjacentPeriod } from './periods.js';
import { convertGuestPurchase, undoDeviceHistory } from './history.js';
import { convertPurchase } from './ledgerStore.js';

test('analytics calendar periods cross leap years and Monday boundaries', () => {
  const week = periodRange('Weekly', '2025-01-05');
  assert.deepEqual(week, { type: 'Weekly', start: '2024-12-30', end: '2025-01-05' });
  assert.equal(adjacentPeriod(week, 1).start, '2025-01-06');
  assert.equal(adjacentPeriod(periodRange('Monthly', '2024-03-31'), -1).end, '2024-02-29');
  assert.equal(adjacentPeriod(periodRange('Annual', '2024-02-29'), 1).start, '2025-01-01');
  assert.equal(adjacentPeriod(periodRange('Daily', '2024-02-29'), 1).end, '2024-03-01');
  assert.deepEqual(adjacentPeriod(periodRange('Custom','2024-02-28','2024-03-01'), 1),
    { type: 'Custom', start: '2024-03-02', end: '2024-03-04' });
  assert.throws(() => periodRange('Custom','2024-03-01','2024-02-01'));
  assert.throws(() => periodRange('Monthly','2025-02-29'));
});

test('guest conversion replaces one personal purchase and undo restores it once', () => {
  const purchase = { kind: 'personal', id: 'p', description: 'Original', amount: 120000, category: 'food', spentOn: '2026-05-01' };
  const group = { id: 'g', self: 'a', members: ['a','b','c'].map(id => ({id,name:id})), entries: [] };
  const entry = { id: 'e', kind: 'expense', description: 'Dinner', payer: 'a', mode: 'Equal', amount: 120000,
    shares: splitAmount(120000,'Equal',['a','b','c'],{}), spentOn: purchase.spentOn };
  for (const target of [null, group]) {
    const items = convertGuestPurchase(target ? [purchase, group] : [purchase], purchase, target, entry, group);
    assert.deepEqual(deviceSpending(items).map(row => row.amount), [40000]);
    const [event] = deviceHistory(items[0]);
    assert.equal(event.action, 'converted');
    const restored = undoDeviceHistory(items,event,'new');
    assert.deepEqual(restored[1],purchase);
    assert.deepEqual(deviceSpending(restored).map(row => row.amount), [120000]);
    assert.throws(() => undoDeviceHistory(restored,event,'new'));
    assert.throws(() => convertGuestPurchase(items,purchase,target,entry,group));
  }
});

test('conversion uses a single versioned write and unlinks an account if someone else paid', async () => {
  const writes = [];
  const client = { rpc(name, args) { writes.push([name, args]); return {data:null}; } };
  await convertPurchase(client,{id:'p',updated_at:'v'}, {payer:'other',description:'Trip',amount:100,
    spentOn:'2026-01-01',mode:'Percent',values:{me:'100'},shares:[{member:'me',amount:100}]},
    'g',[],'me',{category:'travel'},'account');
  assert.equal(writes.length,1);
  const [name, {p_version, p_split}] = writes[0];
  assert.equal(name,'convert_personal_expense');
  assert.equal(p_version,'v');
  assert.equal(p_split.account_id,null);
  assert.equal(p_split.shares[0].percentage_basis_points,10000);
});

import { UserError, userMessage } from './errors.js';

test('unexpected provider messages and sensitive details never reach the user', () => {
  for (const issue of [null, undefined, 'secret-password', new Error('TypeError secret-password'),
    { code: 'P0001', message: 'internal_fn secret-password', details: 'secret-password', hint: 'SQL' },
    { message: 'violates constraint personal_expenses secret-password', code: '23514' },
    { message: 'Failed to fetch https://private.test?token=secret-password' },
    { message: 'Invalid or expired invitation secret-password' }]) {
    const text = userMessage(issue, 'convert');
    assert.doesNotMatch(text, /secret-password|SQL|P0001|internal_fn|TypeError|private.test|personal_expenses|23514/);
    assert.ok(text.length > 10);
  }
  assert.match(userMessage(new Error('unhandled'), 'convert'), /Personal and Split/);
  assert.match(userMessage({}, 'payment'), /balance/);
  assert.match(userMessage({}, 'remove'), /deletion/);
});

test('trusted input validation retains exact guidance and external errors use safe messages', () => {
  assert.equal(userMessage(new UserError('Choose a person.')), 'Choose a person.');
  assert.notEqual(userMessage(new Error('Choose a person.')), 'Choose a person.');
  assert.throws(() => splitAmount(100, 'Percent', ['a'], {a:'50'}), e => /100%/.test(userMessage(e)));
  assert.throws(() => periodRange('Daily','2026-02-31'), e => /YYYY-MM-DD/.test(userMessage(e)));
});

test('common failures direct the user to the right recovery action', () => {
  const cases = [
    [{code:'PGRST301'}, /Sign in again/], [{status:403}, /access/], [{status:429}, /Wait/],
    [{name:'QuotaExceededError'}, /storage/], [{code:'23505'}, /already exist/],
    [{code:'PGRST116'}, /reopen/], [{code:'PGRST202'}, /temporarily unavailable/],
    [{message:'Invalid or expired invitation'}, /new link/], [{message:'Balance has changed'}, /amount still owed/],
    [{message:'This installment already has a recorded payment'}, /already be recorded/],
    [{message:'Only the original owner can undo a conversion.'}, /person who converted/],
    [{message:'Network request failed'}, /internet/],
  ];
  for (const [issue, expected] of cases) assert.match(userMessage(issue), expected);
  assert.match(userMessage({code:'40001'}, 'undo'), /latest change/);
  assert.match(userMessage({name:'AbortError'}, 'payment'), /balance/);
  assert.match(userMessage({status:503}, 'convert'), /Personal and Split/);
});

import { amountKey, calendarDays, categorySettingKey, recentSpends, validateSpend } from './spendEntry.js';
import { listRecentSpends } from './ledgerStore.js';

test('quick entry always requires description and amount, but only requires a category by choice', () => {
  const spend = { description: 'Tea', amount: '12.50', date: '2026-03-01', category: ' ' };
  assert.doesNotThrow(() => validateSpend(spend));
  for (const requireCategory of [false, true]) {
    const input = { ...spend, requireCategory, category: 'food' };
    assert.throws(() => validateSpend({ ...input, description: '  ' }), /description/);
    for (const amount of ['', '0', '1.234', '10000000.01'])
      assert.throws(() => validateSpend({ ...input, amount }), /amount|maximum/);
    assert.throws(() => validateSpend({ ...input, date: '2026-02-29' }), /date/);
    assert.doesNotThrow(() => validateSpend(input));
  }
  assert.throws(() => validateSpend({ ...spend, requireCategory: true }), /category/);
  assert.equal(new Set([undefined, 'account-a', 'account-b'].map(categorySettingKey)).size, 3);
});

test('recent shortcuts include older distinct purchases with private details but no previous date or identity', () => {
  const spend = { kind: 'personal', spentOn: '2026-04-10', amount: 2100, mood: 'happy', accountId: 'a', paymentMedium: 'cash' };
  const items = [
    { ...spend, description: 'Tea' }, { ...spend, description: 'Train' }, { ...spend, description: 'Lunch' },
    { ...spend, description: ' tea ', category: 'food', amount: 2550 },
    { ...spend, description: 'Taxi', spentOn: '2025-01-01' },
    { ...spend, description: 'Private', claimedBy: 'someone' },
    { ...spend, description: 'Shared', kind: 'one_off' }, { kind: 'repayment' },
  ];
  const details = { mood: 'happy', accountId: 'a', paymentMedium: 'cash' };
  assert.deepEqual(recentSpends(items), [
    { ...details, description: 'tea', amount: 2550, category: 'food' },
    { ...details, description: 'Lunch', amount: 2100, category: '' },
    { ...details, description: 'Train', amount: 2100, category: '' },
    { ...details, description: 'Taxi', amount: 2100, category: '' },
  ]);
  assert.deepEqual(recentSpends([]), []);
});

test('recent shortcuts show up to 30 unique spends, newest first for both sources', () => {
  const purchases = Array.from({ length: 40 }, (_, i) => ({
    kind: 'personal', description: 'Trip ' + i, amount: 5000, spentOn: '2026-04-10',
  }));
  const local = recentSpends(purchases);
  assert.equal(local.length, 30);
  assert.equal(local[0].description, 'Trip 39');
  assert.equal(local.at(-1).description, 'Trip 10');
  assert.deepEqual(recentSpends(purchases.slice().reverse(), 'me'), local);
});

test('synced shortcuts are bounded and scoped to the signed-in owner', async () => {
  const query = {
    from(table) { assert.equal(table, 'personal_expenses'); return this; },
    select(fields) { assert.equal(fields, 'description,amount_paise,category,mood,payment_medium,account_id'); return this; },
    eq(field, id) { assert.deepEqual([field, id], ['owner_id', 'me']); this.owner = id; return this; },
    order(field, options) { assert.equal(options.ascending, false); return this; },
    limit(n) {
      assert.equal(this.owner, 'me');
      assert.ok(n <= 30);
      return { data: [{ description: 'Train', amount_paise: '5050', category: 'transport', mood: 'sad', payment_medium: 'upi', account_id: 'bank' }] };
    },
  };
  assert.deepEqual(recentSpends(await listRecentSpends(query, 'me'), 'me'),
    [{ description: 'Train', amount: 5050, category: 'transport', mood: 'sad', paymentMedium: 'upi', accountId: 'bank' }]);
});

test('numeric pad handles fractional rupees, leading zeroes and corrections', () => {
  const type = value => [...value].reduce(amountKey, '');
  assert.equal(type('.123'), '0.12');
  assert.equal(type('00050.0.5'), '50.05');
  assert.equal(amountKey('10.5', 'backspace'), '10.');
  assert.equal(amountKey('', 'backspace'), '');
  assert.equal(parseMoney(type('10000000.00')), 1000000000);
});

test('calendar aligns local day keys to weekdays including leap days and six-week months', () => {
  const leap = calendarDays(periodRange('Monthly', '2024-02-29'));
  assert.equal(leap[4], '2024-02-01');
  assert.equal(leap.filter(Boolean).at(-1), '2024-02-29');
  const month = calendarDays(periodRange('Monthly', '2025-03-01'));
  assert.equal(month.length, 42);
  assert.equal(month[6], '2025-03-01');
  assert.equal(month[36], '2025-03-31');
  assert.equal(month[37], null);
});
