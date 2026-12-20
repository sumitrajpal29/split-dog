import { categoryLabel, deviceCategories, categoryKey, pieSlices, pressedSlice } from './categories';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, Text, View } from 'react-native';
import { QuickAdd } from './SplitFlows';
import { supabase } from './supabaseClient';
import { categoryExpenses, listPersonalExpenses, listRecentSplitShares, readMonthlyRecap, watchLedger } from './ledgerStore';
import { Button, Dialog, money, styles, today } from './ui';

export function PersonalHistory({ userId, onClose }) {
  const [editing, setEditing] = useState(null);
  const [pages, setPages] = useState(1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let version = 0;
    async function load() {
      const ticket = ++version;
      try {
        let cursor = null;
        const rows = [];
        for (let i = 0; i < pages; i++) {
          const page = await listPersonalExpenses(supabase, userId, cursor);
          rows.push(...page.items);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        if (ticket === version) { setResult({ rows, more: !!cursor }); setError(''); }
      } catch (issue) { if (ticket === version) setError(issue.message); }
    }
    void load();
    const stop = watchLedger(supabase, {userId}, load);
    return () => { version++; stop(); };
  }, [userId, pages, retry]);
  if (editing) return <QuickAdd userId={userId} original={editing}
    onClose={() => { setEditing(null); setRetry(n => n + 1); }} />;
  return <Dialog title="Personal expenses" onClose={onClose}>
    {!!error && <><Text style={styles.error}>{error}</Text><Button title="Retry" onPress={()=>setRetry(n=>n+1)} /></>}
    {!result && !error && <ActivityIndicator />}
    {result?.rows.map(e => <View key={e.id} style={styles.card}>
      <Text style={styles.label}>{e.description}</Text>
      <Text style={styles.body}>{money(e.amount_paise)} · {e.spent_on}</Text>
      <Button secondary title="Edit or delete" onPress={() => setEditing(e)} />
    </View>)}
    {result?.rows.length === 0 && <Text style={styles.body}>Your saved personal expenses will appear here.</Text>}
    {result?.more && <Button title="Older expenses" secondary onPress={()=>setPages(n=>n+1)} />}
  </Dialog>;
}

const recentLimit = 5;

export function PersonalOverview({ chart, analytics, onClose, userId, items, revision, onAdd, onEdit, onHistory }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const month = today().slice(0, 7);
  useEffect(() => {
    if (!userId) return;
    let version = 0;
    async function refresh() {
      const ticket = ++version;
      try {
        const [recap, personal, shared] = await Promise.all([
          readMonthlyRecap(supabase, month + '-01'),
          listPersonalExpenses(supabase, userId),
          listRecentSplitShares(supabase, userId, recentLimit),
        ]);
        if (ticket !== version) return;
        setData({
          amount: Number(recap.spending_paise),
          categories: recap.categories,
          rows: [
            ...personal.items.slice(0, recentLimit).map(entry => ({
              original: entry, id: entry.id, description: entry.description, amount: Number(entry.amount_paise), day: entry.spent_on,
            })),
            ...shared.map(entry => ({
              id: entry.id, description: entry.description, day: entry.spent_on, shared: true,
              amount: Number(entry.expense_shares[0].amount_paise),
            })),
          ],
        });
        setError('');
      } catch (issue) {
        if (ticket === version) setError(issue.message || 'Could not load spending.');
      }
    }
    void refresh();
    const stop = watchLedger(supabase, { userId }, refresh);
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { version++; stop(); foreground.remove(); };
  }, [userId, revision, month, retry]);

  const deviceRows = userId ? [] : items.flatMap(item => {
    if (item.kind === 'personal') return [{ category: item.category, original: item, id: item.id, description: item.description, amount: item.amount, day: item.spentOn }];
    if (!item.members) return [];
    const self = item.self ?? item.members[0].id;
    return item.entries.filter(entry => entry.kind === 'expense').flatMap(entry => {
      const share = entry.shares.find(value => value.member === self);
      return share ? [{ category: entry.category, id: entry.id, description: entry.description, amount: share.amount,
        day: entry.spentOn ?? deviceDate(entry.createdAt), shared: true }] : [];
    });
  });
  const amount = userId ? data?.amount
    : deviceRows.reduce((sum, row) => row.day?.startsWith(month) ? sum + row.amount : sum, 0);
  const rows = [...(userId ? data?.rows ?? [] : deviceRows)]
    .sort((a, b) => (b.day ?? '').localeCompare(a.day ?? '')).slice(0, userId ? recentLimit : undefined);
  const monthLabel = new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  return <>
    {analytics && <Dialog title="Analytics" onClose={onClose}>
      <Text style={styles.section}>{monthLabel} · Spending by category</Text>
      {error ? <><Text style={styles.error}>{error}</Text>
        <Button title="Retry" onPress={() => setRetry(n => n + 1)} /></>
        : amount == null ? <ActivityIndicator />
        : <CategoryChart chart={chart} userId={userId} month={month} deviceRows={deviceRows} total={amount} categories={userId ? data.categories : deviceCategories(deviceRows, month)} />}
    </Dialog>}
    <View style={styles.summary}>
      <View style={styles.row}><Text style={styles.label}>Spent this month</Text><Text style={styles.small}>{monthLabel}</Text></View>
      <Text style={styles.summaryAmount}>{amount == null ? '—' : money(amount)}</Text>
      <Text style={styles.small}>Includes your share of splits</Text>
    </View>
    <Button title="+ Add expense" onPress={onAdd} />
    <Text style={styles.section}>Recent spending</Text>
    {!!error && <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="Retry" secondary onPress={() => setRetry(n => n + 1)} /></>}
    {userId && !data && !error && <ActivityIndicator />}
    {(!userId || data) && rows.length === 0 && <Text style={styles.small}>Your spending will appear here.</Text>}
    {rows.map(row => <View key={(row.shared ? 'split:' : 'personal:') + row.id} style={[styles.listRow, styles.row]}>
      <View style={styles.flex}>
        <Text style={styles.label}>{row.description}</Text>
        <Text style={styles.small}>{row.day} · {row.shared ? 'Your share' : 'Personal'}</Text>
      </View>
      <View>
        <Text style={styles.label}>{money(row.amount)}</Text>
        {!row.shared && <Button secondary title="Edit or delete" onPress={() => onEdit(row.original)} />}
      </View>
    </View>)}
    {userId && data && <Button title="Personal expense history" secondary onPress={onHistory} />}
  </>;
}

function deviceDate(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(+date)) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

const palette = ['#137965', '#d88429', '#5466c2', '#c64d70', '#1886a1', '#8661a6', '#849633'];

function SpendingPie({ slices, onSelect }) {
  const radius = 100;
  const disk = { width: radius * 2, height: radius * 2 };
  // Clip a rotating semicircle to the right half. Each piece spans at most 180°.
  return <Pressable accessible={false} style={{ ...disk, alignSelf: 'center' }} onPress={event => {
    const bounds = Platform.OS === 'web' ? event.currentTarget.getBoundingClientRect() : null;
    const row = pressedSlice(slices, event.nativeEvent, radius, bounds);
    if (row) onSelect(row);
  }}>
    <View pointerEvents="none" style={disk}>
      {slices.map(({ start, end }, index) => {
        const parts = end - start > 180 ? [start, start + 180] : [start];
        return parts.map(angle => <View key={angle} style={{ ...disk, position: 'absolute', transform: [{ rotate: angle + 'deg' }] }}>
          <View style={{ marginLeft: radius, width: radius, height: radius * 2, overflow: 'hidden' }}>
            <View style={{ ...disk, marginLeft: -radius, transform: [{ rotate: Math.min(180, end - angle) + 'deg' }] }}>
              <View style={{ width: radius, height: radius * 2, borderTopLeftRadius: radius,
                borderBottomLeftRadius: radius, backgroundColor: palette[index % palette.length] }} />
            </View>
          </View>
        </View>);
      })}
    </View>
  </Pressable>;
}

function SpendingList({ userId, month, deviceRows, category }) {
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    categoryExpenses(supabase, userId, month, category)
      .then(rows => { if (active) setEntries(rows); })
      .catch(issue => { if (active) setError(issue.message || 'Could not load expenses.'); });
    return () => { active = false; };
  }, [userId, month, category, retry]);
  const rows = userId ? entries : deviceRows.filter(row => row.day?.startsWith(month)
    && row.amount > 0 && categoryKey(row.category) === category);
  if (error) return <>
    <Text style={styles.error}>{error}</Text>
    <Button title="Retry" onPress={() => { setError(''); setRetry(n => n + 1); }} />
  </>;
  if (!rows) return <ActivityIndicator />;
  return <>
    <View style={styles.summary}>
      <Text style={styles.label}>{categoryLabel(category)}</Text>
      <Text style={styles.summaryAmount}>{money(rows.reduce((sum, row) => sum + row.amount, 0))}</Text>
    </View>
    {!rows.length && <Text style={styles.body}>No expenses in this category.</Text>}
    {[...rows].sort((a, b) => b.day.localeCompare(a.day)).map(row =>
      <View key={String(!!row.shared) + row.id} style={styles.card}>
        <View style={styles.row}>
          <Text style={[styles.label, styles.flex]}>{row.description}</Text>
          <Text style={styles.label}>{money(row.amount)}</Text>
        </View>
        <Text style={styles.small}>{row.day} · {row.shared ? 'Your split share' : 'Personal'}</Text>
      </View>)}
  </>;
}

function CategoryChart({ total, categories, chart, userId, month, deviceRows }) {
  const [selected, setSelected] = useState(null);
  const rows = categories.filter(row => Number(row.amount_paise) > 0)
    .sort((a, b) => b.amount_paise - a.amount_paise);
  const shared = rows.reduce((sum, row) => sum + Number(row.split_paise), 0);
  if (selected) return <>
    <Button secondary title="‹ All categories" onPress={() => setSelected(null)} />
    <SpendingList userId={userId} month={month} category={selected.category} deviceRows={deviceRows} />
  </>;
  if (!total) return <Text style={styles.body}>No spending this month yet.</Text>;
  const pie = chart === 'Pie';
  return <>
    <View style={styles.summary}>
      <Text style={styles.summaryAmount}>{money(total)}</Text>
      <Text style={styles.body}>Includes {money(shared)} as your share of splits</Text>
    </View>
    {pie ? <>
      <SpendingPie slices={pieSlices(rows, total)} onSelect={setSelected} />
      <Text style={styles.small}>Tap a slice or its label to see expenses.</Text>
      <View style={styles.wrap}>
        {rows.map((row, index) => <Pressable key={row.category ?? ''} accessibilityRole="button"
          onPress={() => setSelected(row)} style={[styles.chip, { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: palette[index % palette.length] }} />
          <Text style={[styles.label, { flexShrink: 1 }]}>{categoryLabel(row.category)} · {percentage(row.amount_paise, total)}</Text>
        </Pressable>)}
      </View>
    </> : <BarChart rows={rows} total={total} onSelect={setSelected} />}
  </>;
}

function percentage(amount, total) {
  const percent = Number(amount) / total * 100;
  return percent < 0.1 ? '<0.1%' : +percent.toFixed(1) + '%';
}

function BarChart({ rows, total, onSelect }) {
  return <>
    <Text style={styles.small}>Tap a category to see expenses.</Text>
    {rows.map(row => {
      const amount = Number(row.amount_paise);
      const split = Number(row.split_paise);
      const percent = amount / total * 100;
      return <Pressable key={row.category ?? ''} accessibilityRole="button" onPress={() => onSelect(row)} style={styles.card}>
        <View style={styles.row}>
          <Text style={[styles.label, styles.flex]}>{categoryLabel(row.category)}</Text>
          <Text style={styles.label}>{money(amount)} ›</Text>
        </View>
        <View style={{ height: 12, borderRadius: 6, overflow: 'hidden', backgroundColor: '#e2ebe7' }}>
          <View style={{ width: percent + '%', height: 12, borderRadius: 6, backgroundColor: '#137965' }} />
        </View>
        <Text style={styles.small}>{percentage(amount, total)} of spending
          {split > 0 ? ' · Your split share ' + money(split) : ''}</Text>
      </Pressable>;
    })}
  </>;
}
