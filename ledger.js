import { UserError } from './errors.js';
export function parseMoney(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return NaN;
  const [whole, fraction = ''] = value.trim().split('.');
  const units = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(units) ? units : NaN;
}

export function splitAmount(total, mode, members, values) {
  if (!Number.isSafeInteger(total) || total <= 0 || !members.length) {
    throw new UserError('Enter a positive amount and select at least one person.');
  }
  const { shares, error } = previewSplit(total, mode, members, values);
  if (error) throw new UserError(error);
  return shares;
}

// Equal and percentage splits can be configured before entering the bill.
// Saving always requires a positive total, even if the split is ready.
export function previewSplit(total, mode, members, values) {
  if (!members.length) return { error: 'Choose at least one person.' };
  const hasTotal = Number.isSafeInteger(total) && total > 0;
  if (mode === 'Equal') {
    if (!hasTotal) return {};
    const base = Math.floor(total / members.length);
    return { shares: members.map((member, index) => ({ member, amount: base + Number(index < total % members.length) })) };
  }
  if (mode === 'Exact' && !hasTotal) return { error: 'Enter the expense amount before setting exact shares.' };
  const inputs = members.map(id => String(values[id] ?? '').trim());
  if (inputs.includes('')) {
    return { error: mode === 'Exact' ? 'Enter an amount for each person.' : 'Enter a percentage for each person.' };
  }
  const parts = inputs.map(parseMoney);
  if (parts.some(part => !Number.isSafeInteger(part))) {
    return { error: 'Use non-negative numbers with up to two decimal places.' };
  }
  const target = mode === 'Exact' ? total : 10000;
  const difference = target - parts.reduce((sum, part) => sum + part, 0);
  if (difference !== 0) {
    return { difference, error: mode === 'Exact' ? 'Shares must add up to the expense amount.' : 'Percentages must add up to 100%.' };
  }
  if (mode === 'Exact') return { shares: members.map((member, index) => ({ member, amount: parts[index] })) };
  if (!hasTotal) return {};

  const ranked = members.map((member, index) => {
    const product = BigInt(total) * BigInt(parts[index]);
    return { member, index, amount: Number(product / 10000n), remainder: Number(product % 10000n) };
  });
  const remaining = total - ranked.reduce((sum, share) => sum + share.amount, 0);
  const winners = new Set([...ranked].sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, remaining).map(share => share.member));
  return { shares: ranked.map(({ member, amount }) => ({ member, amount: amount + Number(winners.has(member)) })) };
}

export function balancesFor(group) {
  const balances = Object.fromEntries(group.members.map(({ id }) => [id, 0]));
  for (const entry of group.entries) {
    if (entry.kind === 'expense') {
      balances[entry.payer] += entry.amount;
      for (const share of entry.shares) balances[share.member] -= share.amount;
    } else {
      balances[entry.from] += entry.amount;
      balances[entry.to] -= entry.amount;
    }
  }
  return balances;
}

export function suggestPayments(balances) {
  const debtors = Object.entries(balances).filter(([, amount]) => amount < 0).sort((a, b) => a[1] - b[1]);
  const creditors = Object.entries(balances).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1]);
  const payments = [];
  let debtor = 0;
  let creditor = 0;
  while (debtor < debtors.length && creditor < creditors.length) {
    const from = debtors[debtor];
    const to = creditors[creditor];
    const amount = Math.min(-from[1], to[1]);
    payments.push({ from: from[0], to: to[0], amount });
    from[1] += amount;
    to[1] -= amount;
    if (from[1] === 0) debtor++;
    if (to[1] === 0) creditor++;
  }
  return payments;
}
