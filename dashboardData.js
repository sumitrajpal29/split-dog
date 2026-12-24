import { balancesFor } from './ledger.js';
import { readMonthlyRecap, spendingPage } from './ledgerStore.js';
import { adjacentPeriod, periodRange } from './periods.js';
import { repeatSpend } from './spendEntry.js';
import { deviceSpending, newestSpendFirst, personalRow, spendingPageSize } from './spending.js';

function sum(rows, field) {
  return rows.reduce((total, row) => total + Number(row[field]), 0);
}

// Net within each group, then keep money due in the two directions separate.
export function balanceTotals(balances) {
  let owed = 0, owe = 0;
  for (const amount of balances) {
    if (amount > 0) owed += amount;
    else owe -= amount;
  }
  return { owed, owe };
}

function comparison(month, today) {
  if (month > today.slice(0, 7) || month === '1000-01') return null;
  const current = periodRange('Monthly', month + '-01');
  const previous = adjacentPeriod(current, -1);
  if (today >= current.end) return { current, previous };
  // Match the number of elapsed days even when last month was shorter.
  const day = String(Math.min(Number(today.slice(-2)), Number(previous.end.slice(-2)))).padStart(2, '0');
  return {
    current: { ...current, end: month + '-' + day },
    previous: { ...previous, end: previous.start.slice(0, 8) + day },
    days: Number(day),
  };
}

function insightText(range, current, previous) {
  if (!previous || !current || previous === current) return null;
  const difference = new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2,
  }).format(Math.abs(current - previous) / 100);
  const when = range.days ? ' over the first ' + range.days + (range.days === 1 ? ' day' : ' days') : '';
  return difference + (current > previous ? ' more' : ' less') + ' than the previous month' + when + '.';
}

// Only suggest matching personal bills in both preceding months. Don't suggest
// frequent purchases or a bill that already has an entry in the current month.
export function recurringSpend(rows, today) {
  const month = periodRange('Monthly', today);
  const previous = adjacentPeriod(month, -1);
  const before = adjacentPeriod(previous, -1);
  const bills = new Map();
  for (const row of rows) {
    if (row.shared || !row.description?.trim() || !row.day || row.day < before.start || row.day > month.end) continue;
    const key = row.description.trim().toLowerCase();
    const bill = bills.get(key) ?? { prior: [], last: [], logged: false };
    if (row.day >= month.start) bill.logged = true;
    else if (row.day >= previous.start) bill.last.push(row);
    else bill.prior.push(row);
    bills.set(key, bill);
  }
  const day = Number(today.slice(-2));
  let nearest = Infinity, result = null;
  for (const { prior, last, logged } of bills.values()) {
    if (logged || prior.length !== 1 || last.length !== 1 || prior[0].amount !== last[0].amount) continue;
    const { day: date } = last[0];
    const due = Number(date.slice(-2));
    if (Math.abs(due - Number(prior[0].day.slice(-2))) > 3 || due > day + 3) continue;
    const distance = Math.abs(day - due);
    if (distance < nearest) {
      nearest = distance;
      result = repeatSpend(last[0].original ?? last[0]);
    }
  }
  return result;
}

export function guestDashboard(items, month, today) {
  const local = items.filter(item => !item.claimedBy).reverse();
  const rows = deviceSpending(local);
  const daily = rows.filter(row => row.day === today).sort(newestSpendFirst);
  const range = comparison(month, today);
  const during = ({ start, end }) => sum(rows.filter(r => r.day >= start && r.day <= end), 'amount');
  const current = rows.filter(row => row.day?.startsWith(month));
  const total = sum(current, 'amount');
  const share = sum(current.filter(row => row.shared), 'amount');
  return {
    ...balanceTotals(local.filter(item => item.members).map(group =>
      balancesFor(group)[group.self ?? group.members[0]?.id] ?? 0)),
    total, personal: total - share, share, charges: 0, budget: null,
    recent: daily.slice(0, spendingPageSize), moreToday: daily.length > spendingPageSize,
    insight: range && insightText(range, during(range.current), during(range.previous)),
    suggestion: month === today.slice(0, 7) ? recurringSpend(rows, today) : null,
  };
}

async function read(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function cloudInsight(client, month, today, total) {
  const range = comparison(month, today);
  if (!range || !total) return null;
  async function during({ start, end }) {
    const categories = await read(client.rpc('spending_by_category', { p_start: start, p_end: end }));
    return sum(categories, 'amount_paise');
  }
  const [current, previous] = await Promise.all([
    range.days ? during(range.current) : total, during(range.previous),
  ]);
  return insightText(range, current, previous);
}

async function pages(query) {
  const all = [];
  for (;;) {
    const rows = await read(query().range(all.length, all.length + 99));
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}

export async function cloudDashboard(client, userId, month, today) {
  const start = month + '-01';
  const { end } = periodRange('Monthly', start);
  const [recap, daily, purchases] = await Promise.all([
    readMonthlyRecap(client, start),
    spendingPage(client, userId, undefined, { day: today }),
    // Recurring suggestions still need a bounded sample across months.
    month === today.slice(0, 7) ? read(client.from('personal_expenses')
      .select('description,amount_paise,spent_on,category,payment_medium,mood,account_id')
      .eq('owner_id', userId).lte('spent_on', end).order('spent_on', { ascending: false })
      .order('created_at', { ascending: false }).limit(120)) : [],
  ]);
  const total = Number(recap.spending_paise);
  const share = sum(recap.categories, 'split_paise');
  const funds = Number(recap.opening_paise) + Number(recap.income_paise);
  const personalRows = purchases.map(personalRow);
  // A user may also type "Loan charges" as a category. Only actual installments
  // count as loan fees, and never their principal.
  const fees = recap.categories.some(row => row.category === 'loan_charges')
    ? await pages(() => client.from('loan_installments').select('charges_paise')
      .eq('owner_id', userId).gt('charges_paise', 0).gte('paid_on', start).lte('paid_on', end).order('id'))
    : [];
  const charges = sum(fees, 'charges_paise');
  return {
    total, personal: total - share - charges, share, charges, budget: funds > 0 ? funds : null,
    recent: daily.rows, moreToday: !!daily.cursor,
    suggestion: month === today.slice(0, 7) ? recurringSpend(personalRows, today) : null,
  };
}


export function memberships(client, owner) {
  return pages(() => client.from('group_members').select('group_id,id').eq('user_id', owner).order('group_id'));
}

export async function memberBalance(client, membership) {
  const [row] = await read(client.rpc('group_balances', { p_group_id: membership.group_id })
    .eq('member_id', membership.id));
  if (!row) throw new Error('Membership changed');
  return Number(row.balance_paise);
}
