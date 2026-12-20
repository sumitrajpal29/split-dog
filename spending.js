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
    if (group.kind === 'personal') return [{ ...group, original: group, day: group.spentOn }];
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

function deviceDate(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(+date)) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
