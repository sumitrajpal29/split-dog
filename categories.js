const defaults = ['food', 'groceries', 'transport', 'shopping', 'bills', 'rent', 'health', 'entertainment', 'travel', 'education'];

export function categoryKey(value) {
  return value?.trim().toLowerCase().replace(/\s+/g, '_') || null;
}

export function categoryLabel(key) {
  return key?.trim() ? key.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : 'Others';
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

export const tabs = ['Personal', 'Split'];

export function visibleTabs(hidden) {
  const visible = tabs.filter(tab => !hidden?.includes(tab));
  return visible.length ? visible : tabs;
}

export function pieSlices(rows, total) {
  let sum = 0;
  return rows.map(row => {
    const start = 360 * sum / total;
    sum += Number(row.amount_paise);
    return { row, start, end: 360 * sum / total };
  });
}

export function sliceAt(slices, x, y) {
  const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  return slices.find(slice => angle < slice.end)?.row;
}

// Web clicks use viewport coordinates. Native presses are relative to the disk.
export function pressedSlice(slices, event, radius, bounds) {
  const x = bounds ? (event.clientX - bounds.left) / bounds.width * 2 - 1
    : event.locationX / radius - 1;
  const y = bounds ? (event.clientY - bounds.top) / bounds.height * 2 - 1
    : event.locationY / radius - 1;
  if (Math.hypot(x, y) <= 1) return sliceAt(slices, x, y);
}
