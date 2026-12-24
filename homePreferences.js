export const sectionNames = { splits: 'Split balances', recent: 'Today’s spending', insight: 'Budget & insights', recurring: 'Recurring suggestions' };
const sections = Object.keys(sectionNames);

export function homePreferences(value = {}) {
  const order = Array.isArray(value?.order) ? value.order.filter(k => sections.includes(k)) : [];
  const hidden = Array.isArray(value?.hiddenSections) ? value.hiddenSections : [];
  return {
    order: [...new Set([...order, ...sections])],
    hiddenSections: sections.filter(k => hidden.includes(k)),
    privacy: value?.privacy === true,
    labelAdd: value?.labelAdd === true,
    limit: Number.isSafeInteger(value?.limit) && value.limit > 0 ? value.limit : null,
  };
}

export function moveSection(order, key, direction) {
  const next = [...order];
  const from = next.indexOf(key);
  const to = from + direction;
  if (from >= 0 && to >= 0 && to < next.length) [next[from], next[to]] = [next[to], next[from]];
  return next;
}
