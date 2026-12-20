const defaults = ['food', 'groceries', 'transport', 'shopping', 'bills', 'rent', 'health', 'entertainment', 'travel', 'education'];

export function categoryKey(value) {
  return value?.trim().toLowerCase().replace(/\s+/g, '_') || null;
}

export function categoryLabel(key) {
  return key ? key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : 'Uncategorized';
}

export function suggestions(value, recent) {
  const query = categoryKey(value) ?? '';
  return [...new Set([...recent, ...defaults])].filter(key => key.includes(query))
    .slice(0, 12).map(id => ({ id, label: categoryLabel(id) }));
}

export function deviceCategories(rows, month) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.day?.startsWith(month) || !row.amount) continue;
    const category = categoryKey(row.category);
    const group = groups.get(category) ?? { category, amount_paise: 0, split_paise: 0 };
    group.amount_paise += row.amount;
    if (row.shared) group.split_paise += row.amount;
    groups.set(category, group);
  }
  return [...groups.values()];
}
