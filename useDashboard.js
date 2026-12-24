import { useEffect, useMemo, useReducer, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from './supabaseClient';
import { watchLedger } from './ledgerStore';
import { userMessage } from './errors';
import { today } from './ui';
import { balanceTotals, cloudDashboard, cloudInsight, guestDashboard, memberBalance, memberships } from './dashboardData';

const increment = n => n + 1;
const empty = {
  loading: true, error: '', recent: [], total: null, personal: null, share: null,
  charges: null, budget: null, insight: null, suggestion: null,
};
const emptyBalances = { owed: null, owe: null, balanceError: '' };

// Balances span all months. Swiping through months must not refetch every group.
// Limit concurrent reads and update just the changed group on a live event.
function useBalances(owner, revision, refreshSpending) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    const stops = [];
    const values = new Map();
    const versions = new Map();
    let refreshTimer;
    const errors = new Map();
    const publish = () => {
      if (errors.size) return failed(errors.values().next().value);
      if (live) setSnapshot({ owner, ...balanceTotals(values.values()), balanceError: '' });
    };
    const failed = issue => {
      if (live) setSnapshot({ owner, ...emptyBalances, balanceError: userMessage(issue, 'groups') });
    };
    async function update(member) {
      const id = member.group_id;
      const version = (versions.get(id) ?? 0) + 1;
      versions.set(id, version);
      try {
        const amount = await memberBalance(supabase, member);
        if (live && versions.get(id) === version) {
          values.set(id, amount);
          errors.delete(id);
        }
      } catch (issue) {
        if (live && versions.get(id) === version) errors.set(id, issue);
      }
    }
    async function load() {
      const groups = await memberships(supabase, owner);
      for (let start = 0; live && start < groups.length; start += 6) {
        await Promise.all(groups.slice(start, start + 6).map(update));
      }
      if (!live) return;
      publish();
      // Reserve realtime capacity for unsettled groups first. Other groups
      // still refresh on foreground, navigation, manual retry and local writes.
      const priority = row => values.get(row.group_id) !== 0 ? 1 : 0;
      groups.sort((a, b) => priority(b) - priority(a));
      for (const member of groups.slice(0, 16)) {
        stops.push(watchLedger(supabase, { groupId: member.group_id }, () => {
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(refreshSpending, 180);
          void update(member).then(publish);
        }));
      }
    }
    void load().catch(failed);
    return () => { live = false; clearTimeout(refreshTimer); stops.forEach(stop => stop()); };
  }, [owner, revision, refreshSpending]);
  return snapshot?.owner === owner ? snapshot : emptyBalances;
}

export function useDashboard({ userId, items, month, revision, active = true }) {
  const owner = active ? userId : null;
  const now = today();
  const [attempt, retry] = useReducer(increment, 0);
  const [event, refreshSpending] = useReducer(increment, 0);
  const [snapshot, setSnapshot] = useState(null);
  const guest = useMemo(() => !userId && guestDashboard(items ?? [], month, now), [userId, items, month, now]);
  const balances = useBalances(owner, revision + ':' + attempt, refreshSpending);

  useEffect(() => {
    if (!owner) return;
    const stop = watchLedger(supabase, { userId: owner }, refreshSpending);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    return () => { stop(); listener.remove(); };
  }, [owner]);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    async function refresh() {
      try {
        const data = await cloudDashboard(supabase, owner, month, now);
        if (!live) return;
        const next = { ...empty, ...data, owner, month, now, loading: false };
        setSnapshot(next);
        // An optional comparison must not block the monthly summary.
        const insight = await cloudInsight(supabase, month, now, data.total).catch(() => null);
        if (live && insight) setSnapshot({ ...next, insight });
      } catch (issue) {
        if (live) setSnapshot({ ...empty, owner, month, now, loading: false, error: userMessage(issue, 'spending') });
      }
    }
    void refresh();
    return () => { live = false; };
  }, [owner, month, revision, now, event, attempt]);

  if (!userId) return { loading: false, error: '', balanceError: '', ...guest, retry };
  const current = snapshot?.owner === userId && snapshot.month === month && snapshot.now === now ? snapshot : empty;
  return { ...current, ...balances, retry };
}
