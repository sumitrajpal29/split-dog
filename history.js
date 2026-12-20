function snapshot(group, entry) {
  if (!entry) return null;
  const name = id => group.members.find(m => m.id === id)?.name;
  return { description: entry.description, amount: entry.amount, day: entry.spentOn,
    method: entry.mode, payer: name(entry.payer),
    shares: entry.shares.map(s => ({ name: name(s.member), amount: s.amount })) };
}

export function logChange(group, before, after) {
  const event = { actor: 'This device', happened_at: Date.now(),
    expense_id: (after ?? before).id, before, after,
    action: !after ? 'deleted' : before ? 'edited' : 'added',
    previous: snapshot(group, before), current_entry: snapshot(group, after) };
  return [event, ...(group.history ?? [])];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Older device records stored only names and amounts. Follow unambiguous edits forward.
export function deviceHistory(group) {
  const history = group.history ?? [];
  const resolved = [];
  for (const event of history) {
    let id = event.expense_id;
    if (!id && event.current_entry) {
      const candidates = group.entries.filter(e => e.kind === 'expense' && same(snapshot(group, e), event.current_entry))
        .map(e => e.id);
      for (const newer of resolved) {
        if (same(newer.previous, event.current_entry)) candidates.push(newer.expense_id);
      }
      if (new Set(candidates).size === 1) id = candidates[0];
    }
    resolved.push({ ...event, expense_id: id, group_id: group.id, groups: { name: group.name },
      source: event, position: history.length - resolved.length });
  }
  return resolved;
}

function legacyEntry(group, item, id, timestamp) {
  function member(name) {
    const matches = group.members.filter(m => m.name === name);
    if (matches.length !== 1) throw Error('Cannot identify the original participants.');
    return matches[0].id;
  }
  const shares = item.shares.map(s => ({ member: member(s.name), amount: s.amount }));
  return { id, kind: 'expense', createdAt: timestamp, description: item.description, spentOn: item.day,
    payer: member(item.payer), amount: item.amount, mode: item.method === 'Percent' ? 'Exact' : item.method,
    shares, values: Object.fromEntries(shares.map(s => [s.member, (s.amount / 100).toFixed(2)])) };
}

export function reverseGuestChange(group, event, newId) {
  const history = deviceHistory(group);
  const index = history.length - event.position;
  const current = history[index];
  const id = current?.expense_id ?? (current?.action === 'deleted' ? newId : null);
  if (!id || !same(current.source, event.source) || history.slice(0, index).some(h => h.expense_id === id))
    throw Error('Cannot safely undo this change. Check the latest history entry.');
  const live = group.entries.find(e => e.id === id) ?? null;
  if (current.after ? !same(live, current.after) : !same(snapshot(group, live), current.current_entry))
    throw Error('Expense changed. Reload history.');
  const prior = current.before ?? (current.previous
    ? legacyEntry(group, current.previous, id, live?.createdAt ?? current.happened_at) : null);
  const entries = group.entries.filter(e => e.id !== id);
  if (prior) entries.unshift(prior);
  const linked = group.history.map((h, i) => i === index ? { ...h, expense_id: id } : h);
  return { ...group, entries, history: logChange({ ...group, history: linked }, live, prior) };
}
