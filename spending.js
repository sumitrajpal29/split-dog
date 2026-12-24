export const spendingPageSize = 30;

export function newestSpendFirst(a, b) {
  const created = row => +new Date(row.original.created_at ?? row.original.createdAt ?? 0);
  return (b.day || '').localeCompare(a.day || '') || created(b) - created(a);
}

export function spendingDays(rows) {
  const days = new Map();
  for (const row of rows) {
    const day = row.day || '';
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(row);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a));
}

export function deviceSpending(items) {
  return items.flatMap(group => {
    if (group.kind === 'personal') return [{ ...group, original: group, day: group.spentOn ?? deviceDate(group.createdAt) }];
    if (!group.members) return [];
    const self = group.self ?? group.members[0]?.id;
    return group.entries.flatMap(entry => {
      if (entry.kind !== 'expense') return [];
      const share = entry.shares.find(value => value.member === self);
      return share?.amount > 0 ? [{
        original: entry, group, shared: true, id: entry.id, description: entry.description,
        category: entry.category, amount: share.amount, day: entry.spentOn ?? deviceDate(entry.createdAt),
      }] : [];
    });
  });
}

export function deviceDate(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(+date)) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function personalRow(original) {
  return { original, id: original.id, description: original.description, day: original.spent_on,
    category: original.category, amount: Number(original.amount_paise) };
}

export function shareRow(original) {
  return { ...personalRow(original), shared: true, category: original.shared_expense_notes[0]?.category,
    group: { id: original.group_id, name: original.groups?.name, kind: original.groups?.kind, creator: original.groups?.created_by, members: [] },
    amount: Number(original.expense_shares[0].amount_paise) };
}

export function groupActivity(group, entries, member) {
  return entries.map(original => {
    const repayment = original.kind === 'payment' || original.kind === 'repayment' || !original.description;
    const payer = original.payer_id ?? original.payer;
    return {
      id: original.id, group, original, shared: !repayment, repayment, groupTotal: true,
      day: original.spent_on ?? original.spentOn ?? deviceDate(original.created_at ?? original.createdAt),
      description: repayment ? 'Repayment' : original.description,
      subtitle: repayment ? member(original.from_member_id ?? original.from) + ' → ' + member(original.to_member_id ?? original.to)
        : 'Paid by ' + member(payer),
      amount: Number(original.amount_paise ?? original.amount),
      category: original.shared_expense_notes?.[0]?.category ?? original.category,
    };
  });
}
