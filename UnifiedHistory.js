import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { categoryKey, categoryLabel } from './categories';
import { userMessage } from './errors';
import { ExpenseDays } from './ExpenseDays';
import { deviceHistoryRows, filterHistory, historyPage, historyPageSize, personHistory } from './historyFilters';
import { adjacentPeriod, periodRange } from './periods';
import { DatePicker } from './SpendEditor';
import { supabase } from './supabaseClient';
import { Button, Chips, Dialog, Icon, IconButton, colors, styles, today } from './ui';

const initial = { query: '', type: '', start: '', end: '', category: '', account: '' };
const searchBatch = historyPageSize * 5;
const dateLabel = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-IN',
  { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function Filters({ filters, update, rows, accounts }) {
  const [picking, setPicking] = useState(null);
  const month = periodRange('Monthly', today());
  const categories = [...new Set([filters.category, ...rows.filter(r => !r.repayment)
    .map(r => categoryKey(r.category) ?? '-')].filter(Boolean))];
  function chooseDay(day) {
    const next = { [picking]: day };
    if (picking === 'start' && filters.end && filters.end < day) next.end = day;
    if (picking === 'end' && filters.start && filters.start > day) next.start = day;
    update(next);
    setPicking(null);
  }
  return <View style={s.filters}>
    <Text style={styles.label}>Date range</Text>
    <View style={styles.wrap}>
      <Button secondary title="This month" onPress={() => update({ start: month.start, end: month.end })} />
      <Button secondary title="Last month" onPress={() => {
        const { start, end } = adjacentPeriod(month, -1);
        update({ start, end });
      }} />
    </View>
    <View style={styles.row}>
      {['start', 'end'].map((key, i) => <Pressable key={key} accessibilityRole="button"
        accessibilityState={{ selected: key === picking }}
        onPress={() => setPicking(picking === key ? null : key)} style={[styles.flex, s.date, picking === key && s.active]}>
        <Text style={styles.small}>{i ? 'To' : 'From'}</Text>
        <Text style={styles.label}>{filters[key] ? dateLabel(filters[key]) : 'Any date'}</Text>
      </Pressable>)}
    </View>
    {!!picking && <DatePicker date={filters[picking] || today()} onPick={chooseDay} />}
    {!!(filters.start || filters.end) && <Button title="Clear dates" secondary onPress={() => {
      setPicking(null); update({ start: '', end: '' });
    }} />}
    {filters.type !== 'Repayments' && !!categories.length && <>
      <Text style={styles.label}>Category</Text>
      <Chips choices={categories.map(id => ({ id, label: categoryLabel(id === '-' ? null : id) }))}
        selected={[filters.category]} onSelect={id => update({ category: filters.category === id ? '' : id })} />
    </>}
    {!!accounts.length && <>
      <Text style={styles.label}>Payment account</Text>
      <Chips choices={[{ id: '-', label: 'Untracked' }, ...accounts.map(a => ({ id: a.id, label: a.name }))]}
        selected={[filters.account]} onSelect={id => update({ account: filters.account === id ? '' : id })} />
    </>}
  </View>;
}

export function UnifiedHistory({ userId, items, revision, onSpend, onClose, group, person, onChanges, deviceAccounts = [], visible = true }) {
  const [filters, setFilters] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(historyPageSize);
  const [scanLimit, setScanLimit] = useState(searchBatch);
  const [cloud, setCloud] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [accountError, setAccountError] = useState('');
  const [retry, setRetry] = useState(0);
  const scope = JSON.stringify([userId, revision, group?.id, filters.type, filters.start, filters.end]);
  const current = cloud?.scope === scope ? cloud : null;
  const rows = useMemo(() => userId ? current?.rows ?? [] : deviceHistoryRows(items.filter(item => item.members && (!group || item.id === group.id))),
    [userId, current, items, group]);
  const scoped = useMemo(() => personHistory(rows, person), [rows, person]);
  const matches = useMemo(() => filterHistory(scoped, filters), [scoped, filters]);
  const more = userId && (!current || current.cursor);
  const loading = !!more && !current?.error && matches.length < limit && rows.length < scanLimit;
  const count = [filters.start || filters.end, filters.category, filters.account].filter(Boolean).length;
  function update(changes) {
    setFilters(previous => ({ ...previous, ...changes }));
    setLimit(historyPageSize);
    const reset = ['start', 'end', 'type'].some(key => key in changes && changes[key] !== filters[key]);
    setScanLimit(reset ? searchBatch : rows.length + searchBatch);
  }
  // Continue searching earlier pages on demand. A new query, closing the
  // screen or changing accounts stops the current request.
  useEffect(() => {
    if (!visible || !loading) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await historyPage(supabase, userId, current?.cursor, controller.signal, { ...filters, splitsOnly: true, groupId: group?.id });
        if (!controller.signal.aborted) setCloud({ scope, cursor: result.cursor,
          rows: [...(current?.rows ?? []), ...result.rows] });
      } catch (issue) {
        if (!controller.signal.aborted) setCloud({ scope, rows: current?.rows ?? [],
          cursor: current?.cursor ?? {}, error: userMessage(issue, 'history') });
      }
    }, filters.query ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [visible, loading, current, userId, scope, filters]);

  useEffect(() => {
    if (!visible || !userId || !expanded) return;
    let active = true;
    async function fetchAccounts() {
      try {
        const { data, error } = await supabase.from('money_accounts').select('id,name')
          .eq('owner_id', userId).order('name').limit(100);
        if (error) throw error;
        if (active) { setAccounts(data); setAccountError(''); }
      } catch (issue) { if (active) setAccountError(userMessage(issue, 'accounts')); }
    }
    void fetchAccounts();
    return () => { active = false; };
  }, [visible, expanded, retry, userId]);

  if (!visible) return null;
  return <Dialog title="Split history" onClose={onClose}>
    <View style={styles.row}>
      <Text numberOfLines={1} style={[styles.label, styles.flex]}>{group?.name ?? person?.name ?? 'All splits'}</Text>
      {!person && <Button secondary title="Changes" icon="history" onPress={onChanges} />}
    </View>
    <View style={styles.row}>
      <View style={s.search}>
        <Icon name="magnify" size={20} />
        <TextInput accessibilityLabel="Search history" style={s.input} placeholder="Name, group or amount"
          placeholderTextColor={colors.muted} returnKeyType="search" value={filters.query}
          onChangeText={query => update({ query })} maxLength={100} />
        {!!filters.query && <IconButton icon="close" label="Clear search" onPress={() => update({ query: '' })} />}
      </View>
      <IconButton icon={count ? 'filter-check' : 'tune-variant'} label={expanded ? 'Hide filters' : 'Filters'}
        onPress={() => setExpanded(!expanded)} />
    </View>
    <View style={s.types}>
      {['', 'Splits', 'Repayments'].map(type =>
        <Pressable key={type} accessibilityRole="button" accessibilityState={{ selected: filters.type === type }}
          style={[s.type, filters.type === type && s.active]}
          onPress={() => update({ type, ...(type === 'Repayments' ? { category: '' } : {}) })}>
          <Text style={s.typeText}>{type || 'All'}</Text>
        </Pressable>)}
    </View>
    {expanded && <>
      <Filters filters={filters} update={update} rows={scoped} accounts={userId ? accounts : deviceAccounts} />
      {!!accountError && <>
        <Text accessibilityRole="alert" style={styles.error}>{accountError}</Text>
        <Button title="Retry accounts" secondary onPress={() => setRetry(n => n + 1)} />
      </>}
      <Button title="Show results" onPress={() => setExpanded(false)} />
    </>}
    {count > 0 && <View style={styles.row}>
      <Text style={styles.small}>{count} filter{count === 1 ? '' : 's'} applied</Text>
      <Button secondary title="Clear filters" onPress={() => update({ ...initial, query: filters.query })} />
    </View>}
    <ExpenseDays rows={matches.slice(0, limit)} onSpend={onSpend} />
    {loading && <View style={styles.row}><ActivityIndicator /><Text style={[styles.flex, styles.small]}>
      {rows.length ? 'Searching older history…' : 'Loading history…'}</Text></View>}
    {!!current?.error && <>
      <Text accessibilityRole="alert" style={styles.error}>{current.error}</Text>
      <Button secondary title="Retry" onPress={() => setCloud({ ...current, error: '' })} />
    </>}
    {!more && !current?.error && !matches.length &&
      <Text style={styles.small}>{scoped.length || filters.query || filters.type || count ? 'No matches. Try another search or clear your filters.'
        : 'Your splits and repayments will appear here.'}</Text>}
    {!loading && !current?.error && (matches.length > limit || !!more) &&
      <Button secondary title={matches.length < limit ? 'Search older entries' : 'Show older entries'} onPress={() => {
        if (matches.length >= limit) setLimit(n => n + historyPageSize);
        setScanLimit(rows.length + searchBatch);
      }} />}
  </Dialog>;
}

const s = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', flex: 1, borderRadius: 14, backgroundColor: '#fff',
    borderWidth: 1, borderColor: colors.outline, paddingLeft: 10, gap: 6 },
  input: { flex: 1, minWidth: 0, color: colors.ink, fontSize: 16, padding: 0, minHeight: 46 },
  types: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', backgroundColor: colors.wash, borderRadius: 16, padding: 3 },
  type: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', minHeight: 44, paddingHorizontal: 6, borderRadius: 14 },
  active: { backgroundColor: colors.accent },
  typeText: { fontSize: 13, color: colors.ink, fontWeight: '600' },
  filters: { gap: 12 },
  date: { borderWidth: 1, borderColor: colors.outline, borderRadius: 12, padding: 10 },
});
