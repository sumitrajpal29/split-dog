import { UserError } from './errors.js';
function snapshot(group, entry) {
  if (!entry) return null;
  const name = id => group.members.find(m => m.id === id)?.name;
  return { description: entry.description, amount: entry.amount, day: entry.spentOn,
    method: entry.mode, payer: name(entry.payer),
    shares: entry.shares.map(s => ({ name: name(s.member), amount: s.amount })) };
}

export function logChange(group, before, after) {
  // Editing private fields doesn't create a shared change or invalidate Undo.
  if (before && after && same(snapshot(group, before), snapshot(group, after)) &&
      same(before.values, after.values)) {
    const history = group.history ?? [];
    const latest = history.find(h => h.expense_id === before.id);
    return history.map(h => h === latest && same(h.after, before) ? { ...h, after } : h);
  }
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
    if (matches.length !== 1) throw new UserError('Cannot identify the original participants.');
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
    throw new UserError('Cannot safely undo this change. Check the latest history entry.');
  const live = group.entries.find(e => e.id === id) ?? null;
  if (current.after ? !same(live, current.after) : !same(snapshot(group, live), current.current_entry))
    throw new UserError('Expense changed. Reload history.');
  let prior = current.before ?? (current.previous
    ? legacyEntry(group, current.previous, id, live?.createdAt ?? current.happened_at) : null);
  const entries = group.entries.filter(e => e.id !== id);
  // Deleted image files are never restored from history.
  if (prior && !live && prior.photoId) {
    const { photoId, ...restored } = prior;
    prior = restored;
  }
  if (prior) entries.unshift(prior);
  const linked = group.history.map((h, i) => i === index ? { ...h, expense_id: id } : h);
  return { ...group, entries, history: logChange({ ...group, history: linked }, live, prior) };
}

export function convertGuestPurchase(items, original, target, entry, oneOff) {
  const purchase = items.find(item => item.kind === 'personal' && item.id === original.id && !item.claimedBy);
  if (!purchase || !same(purchase, original)) throw new UserError('Purchase changed. Reopen it before converting.');
  const group = target ? items.find(item => item.id === target.id && item.members && !item.claimedBy)
    : { ...oneOff, entries: [] };
  if (!group || (target && !same(group.members, target.members)) || group.entries.some(e => e.id === entry.id))
    throw new UserError('Group changed. Reopen the purchase and try again.');
  const history = logChange(group, null, entry);
  history[0] = { ...history[0], action: 'converted', purchase };
  const updated = { ...group, entries: [entry, ...group.entries], history };
  return [...items.filter(item => item !== purchase && item !== group), updated];
}

export function undoDeviceHistory(items, event, newId) {
  const group = items.find(item => item.id === event.group_id && !item.claimedBy);
  if (!group) throw new UserError('Group unavailable. Refresh and try again.');
  if (event.action === 'restored') throw new UserError('Already restored to Personal.');
  const updated = reverseGuestChange(group, event, newId);
  const result = items.map(item => item === group ? updated : item);
  if (event.action === 'converted') {
    const purchase = event.source.purchase;
    if (!purchase || items.some(item => item.id === purchase.id)) throw new UserError('Original purchase unavailable or already restored.');
    updated.history[0].action = 'restored';
    const { photoId, ...restored } = purchase;
    result.push(restored);
  }
  return result;
}
