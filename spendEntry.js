import { UserError } from './errors.js';
import { parseMoney } from './ledger.js';
import { validDay } from './periods.js';
import { categoryKey } from './categories.js';

export const categorySettingKey = owner => 'split-dog-require-category:' + (owner || 'guest');

export function validateSpend({ description, amount, date, category, requireCategory }) {
  if (!description.trim()) throw new UserError('Add a description so you can recognise this expense.');
  const total = parseMoney(amount);
  if (!Number.isSafeInteger(total) || total <= 0)
    throw new UserError('Enter an amount greater than zero with up to two decimal places.');
  if (total > 1000000000) throw new UserError('The maximum expense is ₹1,00,00,000. Check the amount.');
  if (!validDay(date)) throw new UserError('Choose a valid spend date.');
  if (requireCategory && !categoryKey(category)) throw new UserError('Choose a category before saving.');
}

export function amountKey(value, key) {
  if (key === 'backspace') return value.slice(0, -1);
  if (key === '.') return value.includes('.') ? value : (value || '0') + '.';
  const next = (value === '0' ? '' : value) + key;
  return /^\d{1,8}(\.\d{0,2})?$/.test(next) ? next : value;
}

// Only carry editable purchase fields. A repeat gets a new ID and keeps the draft date.
export function repeatSpend(row) {
  return {
    description: row.description.trim(), amount: Number(row.amount_paise ?? row.amount),
    category: row.category ?? '', mood: row.mood ?? '',
    paymentMedium: row.payment_medium ?? row.paymentMedium ?? '',
    accountId: row.account_id ?? row.accountId ?? null,
  };
}

// Guest records are appended in creation order. Cloud records arrive newest first.
export function recentSpends(items, owner) {
  const rows = owner ? items : items.filter(row => row.kind === 'personal' && !row.claimedBy)
    .reverse().sort((a, b) => +new Date(b.createdAt ?? b.spentOn ?? 0) - +new Date(a.createdAt ?? a.spentOn ?? 0));
  const result = [];
  const seen = new Set();
  for (const row of rows) {
    const description = row.description?.trim();
    const amount = Number(row.amount_paise ?? row.amount);
    if (!description || !Number.isSafeInteger(amount) || amount <= 0) continue;
    const key = description.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(repeatSpend(row));
    if (result.length === 30) break;
  }
  return result;
}

export function calendarDays({ start, end }) {
  const offset = new Date(start + 'T00:00:00Z').getUTCDay();
  const count = Number(end.slice(-2));
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
    const day = i - offset + 1;
    return day < 1 || day > count ? null : start.slice(0, 8) + String(day).padStart(2, '0');
  });
}
