import { hasPhoto } from './spendPhotos';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, PanResponder, Pressable, SectionList, StyleSheet, Switch, Text, View } from 'react-native';
import { adjacentPeriod, periodLabel, periodRange } from './periods';
import { categoryKey, categoryLabel } from './categories';
import { parseMoney } from './ledger';
import { SafeAreaView } from 'react-native-safe-area-context';
import { userMessage } from './errors';
import { spendingPage } from './ledgerStore';
import { deviceSpending, newestSpendFirst, spendingDays, spendingPageSize } from './spending';
import { supabase } from './supabaseClient';
import { useDashboard } from './useDashboard';
import { moveSection, sectionNames } from './homePreferences';
import { Button, CloseButton, colors, Dialog, Field, Icon, IconButton, money, styles } from './ui';

const { green, ink, accent, wash, outline } = colors;
const rupees = value => value == null ? '—' : money(value).replace(/\.00$/, '');
const shortcuts = [
  ['analytics', 'chart-bar', 'Analytics'], ['splits', 'account-group-outline', 'Splits'],
  ['finances', 'wallet-outline', 'Finances'], ['settings', 'cog-outline', 'Settings'],
];
const icons = {
  __proto__: null,
  food: ['silverware-fork-knife', '#fae9dd', '#95411e'], transport: ['train', '#e6eff7', '#385a79'],
  travel: ['airplane', '#e6eff7', '#385a79'], groceries: ['basket-outline', '#e8f0e5', green],
  rent: ['home-outline', wash, green], bills: ['receipt', wash, green], shopping: ['shopping-outline', wash, green],
  health: ['heart-outline', '#fae9dd', '#95411e'], entertainment: ['movie-outline', '#f1e9f5', '#715385'],
};

function SpendRow({ row, onPress, format }) {
  const [name, backgroundColor, color] = row.shared ? ['account-group-outline', '#f1e9f5', '#715385']
    : icons[categoryKey(row.category)] ?? ['tag-outline', wash, green];
  return <Pressable accessibilityRole="button" onPress={() => onPress(row)}
    style={({ pressed }) => [s.entry, pressed && styles.pressed]}>
    <View style={[s.square, { backgroundColor }]}><Icon name={name} size={20} color={color} /></View>
    <View style={styles.flex}>
      <Text style={styles.label} numberOfLines={1}>{row.description}</Text>
      <Text style={styles.small} numberOfLines={1}>{row.group?.kind === 'one_off' ? 'Direct split' : row.group?.name ?? categoryLabel(row.category)}</Text>
    </View>
    {hasPhoto(row) && <Icon name="image-outline" size={18} accessibilityLabel="Photo attached" />}
    <View style={styles.trailing}>
      <Text style={styles.label}>{format(row.amount)}</Text>
      {row.shared && <Text style={styles.small}>Your share</Text>}
    </View>
  </Pressable>;
}

const spendKey = row => (row.group?.id ?? 'personal') + ':' + row.id;

export function AllSpends({ userId, items, visible, onClose, onSpend, privacy }) {
  const [limit, setLimit] = useState(spendingPageSize);
  const [page, setPage] = useState({ rows: [], cursor: {}, error: '' });
  const local = useMemo(() => !userId && deviceSpending(items.filter(i => !i.claimedBy).reverse())
    .sort(newestSpendFirst), [items, userId]);
  const rows = userId ? page.rows : local;
  const sections = useMemo(() => spendingDays(rows.slice(0, limit))
    .map(([day, data]) => ({ key: day, data })), [rows, limit]);
  const more = userId ? !!page.cursor : rows.length > limit;
  const loading = userId && more && !page.error && rows.length < limit;
  useEffect(() => {
    if (!visible || !loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    spendingPage(supabase, userId, page.cursor, { signal }).then(result => {
      if (!signal.aborted) setPage({ rows: rows.concat(result.rows), cursor: result.cursor, error: '' });
    }).catch(issue => {
      if (!signal.aborted) setPage({ ...page, error: userMessage(issue, 'spending') });
    });
    return () => controller.abort();
  }, [visible, loading, userId, page, rows]);

  if (!visible) return null;
  const format = value => privacy ? '••••' : rupees(value);
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
    <SafeAreaView style={styles.safe}>
      <View style={[styles.shellWidth, styles.flex]}>
        <View style={[styles.row, { paddingHorizontal: 20, paddingVertical: 12 }]}>
          <Text style={styles.heading}>All spends</Text>
          <CloseButton onPress={onClose} />
        </View>
        <SectionList sections={sections} keyExtractor={spendKey} stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 32 }}
          renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={[styles.section, { marginTop: 18, marginBottom: 6 }]}>
            {section.key ? new Date(section.key + 'T00:00:00').toLocaleDateString('en-IN',
              { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown date'}
          </Text>}
          renderItem={({ item }) => <SpendRow row={item} format={format} onPress={onSpend} />}
          ListFooterComponent={<View style={{ marginTop: 16, gap: 12 }}>
            {loading ? <ActivityIndicator accessibilityLabel="Loading spends" /> : page.error ? <>
              <Text accessibilityRole="alert" style={styles.error}>{page.error}</Text>
              <Button secondary title="Retry" onPress={() => setPage({ ...page, error: '' })} />
            </> : more ? <Button secondary title="Load more" onPress={() => setLimit(n => n + spendingPageSize)} />
              : !rows.length && <Text style={styles.body}>No spends yet.</Text>}
          </View>} />
      </View>
    </SafeAreaView>
  </Modal>;
}

export function AppHeader({ session, onAccount, onBack, onHistory, title }) {
  const user = session?.user;
  const profile = user?.user_metadata?.full_name || user?.email || 'Account';
  const initials = String(profile).trim().split(/\s+/).slice(0, 2).map(v => v[0]).join('').toUpperCase();
  return <View style={[s.width, styles.row, s.header]}>
    <View style={[s.inline, styles.flex]}>
      {onBack ? <IconButton icon="arrow-left" label="Back" onPress={onBack} /> : <Icon name="dog" size={31} />}
      <Text accessibilityRole="header" style={[styles.brand, { flexShrink: 1 }]} numberOfLines={1}>{title}</Text>
    </View>
    {onHistory ? <IconButton label="History" icon="history" onPress={onHistory} /> :
    <Pressable accessibilityRole="button" accessibilityLabel={user ? 'Account and sync' : 'Sign in'} onPress={onAccount}
      style={({ pressed }) => [s.inline, s.hit, pressed && styles.pressed]}>
      {!user && <Text style={s.link}>Sign in</Text>}
      <View style={s.avatar}>{user ? <Text style={s.link}>{initials}</Text> : <Icon name="account-outline" size={21} />}</View>
    </Pressable>}
  </View>;
}

export function FloatingAdd({ title, expanded, onPress, onLongPress }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint="Hold for more actions"
    onPress={onPress} onLongPress={onLongPress}
    style={({ pressed }) => [s.add, expanded && { paddingHorizontal: 19 }, pressed && styles.pressed]}>
    <Icon name="plus" color="#fff" size={28} />
    {expanded && <Text style={styles.buttonText}>{title}</Text>}
  </Pressable>;
}

function SpendingCard({ data, month, selectMonth, open, format, privacy, onPrivacy, now }) {
  const period = periodRange('Monthly', month + '-01');
  const current = now.slice(0, 7);
  function shift(n) {
    if ((n > 0 && month >= current) || (n < 0 && month <= '1000-01')) return;
    selectMonth(adjacentPeriod(period, n).start.slice(0, 7));
  }
  const swipe = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > 2 * Math.abs(g.dy),
    onPanResponderRelease: (_, g) => { if (Math.abs(g.dx) > 42) shift(g.dx < 0 ? 1 : -1); },
  });
  const fields = [['Personal', data.personal], ['Your share of splits', data.share]];
  if (data.charges > 0) fields.push(['Loan fees', data.charges]);
  return <View style={s.hero} {...swipe.panHandlers}>
    <View style={s.heroNav}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous month" style={s.icon} onPress={() => shift(-1)}>
        <Icon name="chevron-left" color={accent} />
      </Pressable>
      <Text style={s.month}>{periodLabel(period)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Next month" disabled={month >= current} style={s.icon} onPress={() => shift(1)}>
        <Icon name="chevron-right" color={month >= current ? '#80a897' : accent} />
      </Pressable>
      <View style={styles.flex} />
      <Pressable accessibilityRole="button" accessibilityLabel={privacy ? 'Show amounts' : 'Hide amounts'} style={s.icon} onPress={onPrivacy}>
        <Icon name={privacy ? 'eye-off-outline' : 'eye-outline'} color="#fff" size={21} />
      </Pressable>
    </View>
    <Pressable accessibilityRole="button" accessibilityHint="Open analytics for this month" onPress={() => open('analytics', { month })}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text style={s.sub}>Total spent</Text>
          <Text style={s.total} adjustsFontSizeToFit numberOfLines={1}>{format(data.total)}</Text>
        </View>
        {data.loading ? <ActivityIndicator color={accent} /> : <Icon name="arrow-top-right" color={accent} size={20} />}
      </View>
      <View style={s.fields}>
        {fields.map(([title, value], i) => <View key={title} style={[styles.flex, i > 0 && s.divide]}>
          <Text style={s.sub}>{title}</Text><Text style={s.value} adjustsFontSizeToFit numberOfLines={1}>{format(value)}</Text>
        </View>)}
      </View>
    </Pressable>
  </View>;
}

function Budget({ total, limit, available }) {
  if (!limit || total == null) return null;
  const remaining = limit - total;
  return <View style={styles.field}>
    <View style={styles.row}>
      <Text style={[styles.label, styles.flex]}>{rupees(Math.abs(remaining))} {remaining < 0 ? 'over budget' : 'left'}</Text>
      <Text style={styles.small}>of {rupees(limit)} {available ? 'available' : 'budget'}</Text>
    </View>
    <View style={s.track}>
      <View style={{ height: 6, backgroundColor: remaining < 0 ? '#a1472c' : green,
        width: Math.min(100, Math.max(0, total * 100 / limit)) + '%' }} />
    </View>
  </View>;
}

export function Dashboard({ userId, items, month, selectMonth, revision, active, settings, update,
  open, onSplits, onSpend, onRepeat, now }) {
  const data = useDashboard({ userId, items, month, revision, active });
  const { privacy, order, hiddenSections, limit } = settings;
  const format = value => privacy ? '••••' : rupees(value);
  const recent = data.recent ?? [];
  const budget = limit || data.budget;
  const sections = {
    splits: <Pressable accessibilityRole="button" onPress={onSplits}
      style={({ pressed }) => [s.balances, pressed && styles.pressed]}>
      <View style={s.splitIcon}><Icon name="account-group-outline" /></View>
      <View style={styles.flex}><Text style={styles.small}>You owe</Text><Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{format(data.owe)}</Text></View>
      <View style={styles.flex}><Text style={styles.small}>You’re owed</Text><Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{format(data.owed)}</Text></View>
      <Icon name="chevron-right" size={19} />
    </Pressable>,
    recent: <View>
      <View style={styles.row}>
        <Text style={styles.section}>Today’s spending</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Show all" onPress={() => open('spends')} style={[s.inline, s.hit]}>
          <Text style={s.link}>Show all</Text><Icon name="chevron-right" size={16} />
        </Pressable>
      </View>
      {recent.map(row => <SpendRow key={spendKey(row)} row={row} format={format} onPress={onSpend} />)}
      {data.moreToday && <Button secondary title="See remaining spends" onPress={() => open('spends')} />}
      {!data.error && !data.loading && !recent.length && <View style={s.empty}>
        <View style={s.emptyIcon}><Icon name="wallet-outline" size={28} /></View>
        <Text style={styles.section}>No spends today</Text>
        <Text style={styles.small}>Tap + to record an expense or split a bill.</Text>
      </View>}
    </View>,
    insight: !privacy && !data.error && (!!data.insight || budget > 0) && <View style={s.tip}>
      <Budget total={data.total} limit={budget} available={!limit} />
      {!!data.insight && <View style={s.inline}><Icon name="lightbulb-outline" size={18} />
        <Text style={[styles.small, styles.flex]}>{data.insight}</Text></View>}
    </View>,
    recurring: !privacy && data.suggestion && month === now.slice(0, 7) &&
      <Pressable accessibilityRole="button" onPress={() => onRepeat(data.suggestion)} style={[s.tip, styles.row]}>
        <Icon name="repeat" size={20} />
        <View style={styles.flex}><Text style={styles.small}>Looks recurring · Add again?</Text>
          <Text style={styles.label}>{data.suggestion.description} · {rupees(data.suggestion.amount)}</Text>
        </View><Icon name="chevron-right" />
      </Pressable>,
  };
  return <>
    <SpendingCard {...{ data, month, selectMonth, open, format, privacy, now }} onPrivacy={() => update({ privacy: !privacy })} />
    <View style={s.shortcuts}>
      {shortcuts.map(([key, icon, title]) => <Pressable key={key} accessibilityRole="button" accessibilityLabel={title}
        onPress={() => key === 'splits' ? onSplits() : open(key, key === 'analytics' && month !== now.slice(0, 7) ? { month } : {})}
        style={({ pressed }) => [s.shortcut, pressed && styles.pressed]}>
        <View style={s.square}><Icon name={icon} size={23} /></View>
        <Text style={s.shortcutLabel}>{title}</Text>
      </Pressable>)}
    </View>
    {!!(data.error || data.balanceError) && <View style={styles.field}>
      <Text accessibilityRole="alert" style={styles.error}>{data.error || data.balanceError}</Text>
      <Button title="Retry" secondary onPress={data.retry} />
    </View>}
    {order.filter(k => !hiddenSections.includes(k)).map(k => <React.Fragment key={k}>{sections[k]}</React.Fragment>)}
  </>;
}

export function NavRow({ title, icon, onPress }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress}
    style={({ pressed }) => [styles.listRow, s.inline, pressed && styles.pressed]}>
    <Icon name={icon} size={20} /><Text style={[styles.body, styles.flex]}>{title}</Text><Icon name="chevron-right" size={19} />
  </Pressable>;
}

export function Toggle({ title, description, value, onChange }) {
  return <View style={styles.row}>
    <View style={styles.flex}><Text style={styles.label}>{title}</Text>
      {!!description && <Text style={styles.small}>{description}</Text>}</View>
    <Switch accessibilityLabel={title} trackColor={{ false: '#a5b3aa', true: green }} value={value} onValueChange={onChange} />
  </View>;
}

export function CustomizeHome({ settings, update, onClose }) {
  const { order, hiddenSections } = settings;
  return <Dialog title="Customize Home" onClose={onClose}>
    <Toggle title="Label the + button" value={settings.labelAdd} onChange={labelAdd => update({ labelAdd })} />
    <Toggle title="Hide amounts on Home" value={settings.privacy} onChange={privacy => update({ privacy })} />
    <Text style={styles.section}>Sections</Text>
    {order.map((k, index) => <View key={k} style={[styles.row, styles.listRow]}>
      <View style={styles.flex}>
        <Toggle title={sectionNames[k]} value={!hiddenSections.includes(k)}
          onChange={visible => update({ hiddenSections: visible ? hiddenSections.filter(id => id !== k) : [...hiddenSections, k] })} />
      </View>
      <IconButton label={'Move ' + sectionNames[k] + ' up'} icon="chevron-up" disabled={!index}
        onPress={() => update({ order: moveSection(order, k, -1) })} />
      <IconButton label={'Move ' + sectionNames[k] + ' down'} icon="chevron-down" disabled={index === order.length - 1}
        onPress={() => update({ order: moveSection(order, k, 1) })} />
    </View>)}
    <Text style={styles.small}>Recurring suggestions come from similar monthly expenses. You choose whether to save them.</Text>
    <Button title="Done" onPress={onClose} />
  </Dialog>;
}

export function BudgetForm({ limit, update, onClose }) {
  const [draft, setDraft] = useState(limit ? String(limit / 100) : '');
  const [error, setError] = useState('');
  function save(value) {
    if (value !== null && (!Number.isSafeInteger(value) || value <= 0)) {
      setError('Enter a positive amount with up to two decimal places.');
      return;
    }
    update({ limit: value });
    onClose();
  }
  return <Dialog title="Monthly budget" onClose={onClose}>
    <Text style={styles.body}>Set a spending target for each month on this device. This leaves your account balances unchanged.</Text>
    <Field label="Monthly limit (₹)" numeric value={draft} onChangeText={setDraft} maxLength={13} />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Save budget" onPress={() => save(parseMoney(draft))} />
    {!!limit && <Button secondary title="Remove budget" onPress={() => save(null)} />}
  </Dialog>;
}

const s = StyleSheet.create({
  width: { width: '100%', alignSelf: 'center', maxWidth: 560 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  header: { paddingHorizontal: 20, paddingVertical: 8 },
  hit: { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  avatar: { width: 36, height: 36, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: wash },
  hero: { backgroundColor: '#204f3f', borderRadius: 23, paddingHorizontal: 20, paddingTop: 5, paddingBottom: 17, gap: 2 },
  heroNav: { flexDirection: 'row', alignItems: 'center', marginHorizontal: -12 },
  icon: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  month: { fontWeight: '600', fontSize: 15, color: '#fff' },
  sub: { fontSize: 13, color: '#edf6eb' },
  total: { fontSize: 39, letterSpacing: -1.4, fontWeight: '700', color: '#fff', marginVertical: 2, fontVariant: ['tabular-nums'] },
  fields: { flexDirection: 'row', marginTop: 11 },
  divide: { paddingLeft: 16, borderLeftColor: '#ffffff44', borderLeftWidth: 1 },
  value: { color: '#fff', fontWeight: '600', fontSize: 16, marginTop: 3 },
  shortcuts: { flexDirection: 'row', marginHorizontal: -8, paddingVertical: 2 },
  shortcut: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 3 },
  shortcutLabel: { fontWeight: '600', fontSize: 13, color: ink },
  square: { width: 44, height: 44, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: wash },
  balances: { flexDirection: 'row', alignItems: 'center', backgroundColor: wash, paddingHorizontal: 14, paddingVertical: 12, gap: 10, borderRadius: 18 },
  splitIcon: { alignItems: 'center', paddingRight: 6 },
  link: { color: green, fontWeight: '600', fontSize: 14 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 66, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: outline },
  empty: { alignItems: 'center', paddingTop: 16, paddingBottom: 24, gap: 7 },
  emptyIcon: { backgroundColor: '#e7eddb', width: 56, height: 56, borderRadius: 28, justifyContent: 'center', alignItems: 'center' },
  tip: { borderRadius: 16, backgroundColor: wash, padding: 15, gap: 10 },
  track: { borderRadius: 5, backgroundColor: '#d1dfcf', overflow: 'hidden' },
  add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minWidth: 58, minHeight: 58, gap: 6,
    borderRadius: 31, elevation: 5, backgroundColor: green, boxShadow: '0 4px 10px #123f3026' },
});
