import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudGroups, deviceAccounts, finishImport, namedGroup, peopleFromInput, splitDirectory } from './splitDirectory.js';
import { deviceHistoryRows, historyPage, personHistory } from './historyFilters.js';
import { deviceHistory, logChange, reverseGuestChange } from './history.js';
import { recentSpends } from './spendEntry.js';

const bill = { id: 'b', description: 'Lunch', amount: 5000, kind: 'expense', payer: 'me',
  shares: [{ member: 'me', amount: 2500 }, { member: 'peer', amount: 2500 }],
  createdAt: 200, spentOn: '2026-05-02', accountId: 'wallet' };
const direct = { id: 'lunch', name: 'Lunch', kind: 'one_off', self: 'me',
  members: [{ id: 'me', name: 'You' }, { id: 'peer', name: 'Ravi', personId: 'r' }], entries: [bill] };
const payment = { id: 'pay', kind: 'payment', from: 'peer', to: 'me', amount: 1000, createdAt: 300, accountId: 'wallet' };

test('only explicit groups appear in Groups, while direct bills and repayments net per person', () => {
  const items = [direct, { ...direct, id: 'return', entries: [{ ...bill, payer: 'peer' }] },
    { ...direct, id: 'other', entries: [bill, payment] }];
  const list = splitDirectory(items, [{ id: 'r', name: 'Ravi' }, { id: 'separate', name: 'Ravi' }]);
  assert.equal(list.groups.length, 0);
  assert.deepEqual(list.people.map(p => [p.id, p.balance]), [['r', 1500], ['separate', 0]]);
  assert.equal(list.people[0].ledgers[0].group.id, 'other');
  assert.equal(splitDirectory([direct, { ...direct, id: 'claimed', claimedBy: 'someone' }]).people[0].balance, 2500);
});

test('group creation reuses selected identities with fresh member IDs and validates names', () => {
  let n = 0;
  const next = () => String(++n);
  const people = peopleFromInput(' Sam, Ravi ', next);
  const group = namedGroup(' Trip ', people, next);
  assert.equal(group.name, 'Trip');
  assert.equal(group.members[1].personId, people[0].id);
  assert.notEqual(group.members[1].id, people[0].id);
  assert.throws(() => namedGroup('Trip', [], next));
  assert.throws(() => namedGroup('Trip', [...people, ...people], next));
  assert.throws(() => peopleFromInput('You, Ravi', next));
  assert.throws(() => peopleFromInput('Ravi, ravi', next));
});

test('recent-first order follows use, including backdated spends, and skips nonparticipants', () => {
  const group = { ...direct, id: 'g', name: 'Trip', kind: 'named', createdAt: 100,
    members: [...direct.members, { id: 'c', name: 'Cam' }], entries: [bill, payment] };
  const old = { ...direct, kind: 'named', id: 'old', name: 'Home', createdAt: 150 };
  const list = splitDirectory([old, group], [{ id: 'new', name: 'Priya', createdAt: 250 }]);
  assert.deepEqual(list.groups.map(g => g.id), ['g', 'old']);
  assert.deepEqual(list.people.map(p => p.id), ['r', 'new', 'g:c']);
  const spend = { ...bill, kind: 'personal' };
  const latest = { ...spend, createdAt: 400, description: 'Train', spentOn: '2026-04-01' };
  assert.deepEqual(recentSpends([spend, latest]).map(r => r.description), ['Train', 'Lunch']);
});

test('cloud directory uses account and contact IDs, and excludes groups without a self member', () => {
  const group = { group_id: 'trip', name: 'Trip', kind: 'named', created_by: 'owner', created_at: '2026-05-10' };
  const owner = { ...group, id: 'me', user_id: 'owner', display_name: 'You', balance_paise: '-2500' };
  const peer = { ...group, id: 'friend', person_id: 'r', display_name: 'Ravi', balance_paise: '2500' };
  const list = splitDirectory(cloudGroups([owner, peer, { ...peer, group_id: 'other' }], 'owner'));
  assert.deepEqual(list.all.map(g => g.id), ['trip']);
  assert.equal(list.people[0].id, 'r');
  assert.equal(list.people[0].balance, -2500);
});

test('person history uses exact members for bills and repayments, including a payer outside the shares', () => {
  const group = { ...direct, members: [...direct.members, { id: 'c', name: 'Cam' }],
    entries: [bill, payment, { ...payment, id: 'exclude', from: 'c' },
      { ...bill, id: 'not-included', shares: [{ member: 'me', amount: 5000 }] }] };
  const person = splitDirectory([group]).people.find(p => p.id === 'r');
  const rows = [...deviceHistoryRows([group]), { id: 'cloud', group, original: { payer_id: 'peer', expense_shares: [] } }];
  assert.deepEqual(personHistory(rows, person).map(r => r.id).sort(), ['b', 'cloud', 'payment-pay']);
});

test('scoped cloud history queries only shared tables and filters both by the group', async () => {
  const calls = [];
  const client = { from(table) {
    return {
      select() { return this; }, order() { return this; },
      eq(field, id) { if (field === 'group_id') calls.push([table, id]); return this; },
      range() { assert.notEqual(table, 'personal_expenses'); return { data: [] }; },
    };
  }};
  await historyPage(client, 'owner', undefined, null, { splitsOnly: true, groupId: 'trip' });
  assert.deepEqual(calls, [['expenses', 'trip'], ['repayments', 'trip']]);
});

test('wallet reflects full bills paid, personal spends, and both repayment directions without double charging imports', () => {
  const wallet = { id: 'wallet', name: 'Cash', kind: 'payment_option', opening: 10000 };
  const personal = { ...bill, amount: 500, kind: 'personal' };
  const entries = [bill, { ...bill, payer: 'peer' }, { ...bill, spentOn: '2026-06-02' }, payment,
    { ...payment, amount: 100, from: 'me', to: 'peer' }];
  const group = { ...direct, entries };
  const remaining = items => deviceAccounts(items, '2026-05-02')[0].balance_paise;
  assert.equal(remaining([wallet, personal, group]), 5400);
  const imported = finishImport([wallet, personal, { ...group, claimedBy: 'owner' }], group.id, 'owner');
  assert.equal(remaining(imported), 5400);
  assert.equal(remaining(finishImport(imported, group.id, 'owner')), 5400);
  assert.equal(JSON.stringify(imported[0]).includes('Lunch'), false);
});

test('private-only edits do not create a split change or prevent undoing the bill', () => {
  const group = { ...direct, history: logChange(direct, null, bill) };
  const updated = { ...bill, paymentMedium: 'upi', mood: 'happy' };
  const edited = { ...group, entries: [updated], history: logChange(group, bill, updated) };
  const history = deviceHistory(edited);
  assert.equal(history.length, 1);
  assert.equal(JSON.stringify(history[0].current_entry).includes('happy'), false);
  assert.deepEqual(reverseGuestChange(edited, history[0]).entries, []);
});

test('legacy member IDs stay scoped to their bill until the user selects an existing person', () => {
  const legacy = { ...direct, members: [{ id: 'me', name: 'You' }, { id: 'peer', name: 'Ravi' }] };
  const list = splitDirectory([legacy, { ...legacy, id: 'cab' }]);
  assert.equal(list.people.length, 2);
  assert.deepEqual(list.people.map(p => p.balance), [2500, 2500]);
  assert.equal(splitDirectory([{ ...legacy, entries: [] }]).all.length, 0);
});
