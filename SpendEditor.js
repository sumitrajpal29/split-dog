import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CategoryField, RequireCategory } from './CategoryField';
import { categoryKey, categoryLabel } from './categories';
import { listRecentSpends } from './ledgerStore';
import { adjacentPeriod, periodLabel, periodRange } from './periods';
import { amountKey, calendarDays, recentSpends } from './spendEntry';
import { supabase } from './supabaseClient';
import { Button, CloseButton, Icon, IconButton, colors, money, styles, today } from './ui';

function RecentSpends({ userId, items, onPick, compact }) {
  const [recent, setRecent] = useState(() => userId ? [] : recentSpends(items));
  const scroller = useRef(null);
  const offset = useRef(0);
  const [edge, setEdge] = useState('start');
  const { width } = useWindowDimensions();
  useEffect(() => {
    if (!userId) return;
    let active = true;
    listRecentSpends(supabase, userId).then(rows => {
      if (active) setRecent(recentSpends(rows, userId));
    }).catch(() => { /* Optional shortcuts must not block offline entry. */ });
    return () => { active = false; };
  }, [userId]);
  if (!recent.length) return null;
  const scrollable = recent.length > 3;
  const arrows = scrollable && Platform.OS === 'web' && width >= 700;
  const gap = 8;
  // Leave part of the next card in view on touch screens.
  const rowWidth = Math.min(width, 480) - 32;
  const cardWidth = arrows ? 108 : Math.floor((rowWidth - 32) / (rowWidth < 336 ? 2 : 3)) - gap;
  function page(direction) {
    scroller.current?.scrollTo({ x: Math.max(0, offset.current + direction * 2 * (cardWidth + gap)), animated: true });
  }
  const cards = recent.map(row => <Pressable key={row.description} accessibilityRole="button"
    accessibilityLabel={'Repeat ' + row.description + ', ' + money(row.amount)}
    onPress={() => onPick(row)} style={({ pressed }) => [s.recent, scrollable ? { width: cardWidth } : styles.flex,
      compact && { minHeight: 48, padding: 5 }, pressed && styles.pressed]}>
    <Text numberOfLines={1} style={[s.actionText, s.recentText]}>{row.description}</Text>
    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.small, s.recentText]}>{money(row.amount)}</Text>
  </Pressable>);
  return <View style={[s.recents, { gap, marginTop: compact ? 4 : 12 }]} accessibilityLabel="Recent spends">
    {arrows && <IconButton icon="chevron-left" label="Newer spends" disabled={edge === 'start'} onPress={() => page(-1)} />}
    {scrollable ? <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap }} scrollEventThrottle={32}
      onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
        offset.current = contentOffset.x;
        setEdge(contentOffset.x <= 1 ? 'start' : contentOffset.x + layoutMeasurement.width >= contentSize.width - 1 ? 'end' : null);
      }}>
      {cards}
    </ScrollView> : cards}
    {arrows && <IconButton icon="chevron-right" label="Older spends" disabled={edge === 'end'} onPress={() => page(1)} />}
  </View>;
}

export function DatePicker({ date, onPick }) {
  const [month, setMonth] = useState(() => periodRange('Monthly', date));
  const now = today();
  const yesterday = adjacentPeriod(periodRange('Daily', now), -1).start;
  const days = calendarDays(month);
  return <>
    <View style={styles.wrap}>
      <Button secondary title="Today" onPress={() => onPick(now)} />
      <Button secondary title="Yesterday" onPress={() => onPick(yesterday)} />
    </View>
    <View style={styles.row}>
      <IconButton icon="chevron-left" label="Previous month" disabled={month.start === '1000-01-01'}
        onPress={() => setMonth(adjacentPeriod(month, -1))} />
      <Text style={styles.label}>{periodLabel(month)}</Text>
      <IconButton icon="chevron-right" label="Next month" disabled={month.end === '9999-12-31'}
        onPress={() => setMonth(adjacentPeriod(month, 1))} />
    </View>
    <View>
      <View style={s.week}>{['Su','Mo','Tu','We','Th','Fr','Sa'].map(day =>
        <Text key={day} style={[styles.small, styles.flex, s.center]}>{day}</Text>)}</View>
      {Array.from({ length: days.length / 7 }, (_, week) => <View key={week} style={s.week}>
        {days.slice(week * 7, week * 7 + 7).map((day, i) => day
          ? <Pressable key={day} accessibilityRole="button" accessibilityLabel={day}
            accessibilityState={{ selected: day === date }} onPress={() => onPick(day)}
            style={[s.day, day === date && s.active]}>
            <Text style={[styles.body, day === now && s.today]}>{Number(day.slice(-2))}</Text>
          </Pressable> : <View key={i} style={styles.flex} />)}
      </View>)}
    </View>
  </>;
}

export function SpendAction({ icon, title, label, onPress, selected, dropdown }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? title} onPress={onPress}
    style={({ pressed }) => [s.action, selected && s.active, pressed && styles.pressed]}>
    {icon && <Icon name={icon} size={18} />}
    <Text numberOfLines={1} style={s.actionText}>{title}</Text>
    {dropdown && <Icon name="chevron-down" size={16} />}
  </Pressable>;
}

function Keypad({ onKey }) {
  return [['1','2','3'], ['4','5','6'], ['7','8','9'], ['.','0','backspace']].map(row =>
    <View key={row[0]} style={s.keyRow}>{row.map(key =>
      <Pressable key={key} accessibilityRole="button" accessibilityLabel={key === 'backspace' ? 'Backspace' : key}
        style={({ pressed }) => [s.key, pressed && styles.pressed]} onPress={() => onKey(key)}>
        {key === 'backspace' ? <Icon name="backspace-outline" color={colors.ink} />
          : <Text style={s.digit}>{key}</Text>}
      </Pressable>)}
    </View>);
}

export function SpendEditor({ photo, onRepeat, userId, deviceItems, editing, mode, onMode, amount, setAmount,
  description, setDescription, date, setDate, category, setCategory, detailsLabel,
  sheet, openSheet, panel, hideDone, doneDisabled, onDone, children, deleteAction, onClose, onSave, saveLabel, busy, error }) {
  const required = useContext(RequireCategory);
  const [typing, setTyping] = useState(false);
  const [compact, setCompact] = useState(false);
  const now = today();
  const dayLabel = date === now ? 'Today' : new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', {
    timeZone: 'UTC', day: 'numeric', month: 'short',
    ...(date.slice(0, 4) === now.slice(0, 4) ? {} : { year: 'numeric' }),
  });
  const tag = categoryKey(category);
  function dismiss() {
    Keyboard.dismiss();
    openSheet(null);
  }
  function back() {
    if (sheet) dismiss();
    else if (!busy) onClose();
  }
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = Keyboard.addListener('keyboardDidHide', () => setTyping(false));
    return () => listener.remove();
  }, []);
  const amountSize = Math.min(compact ? 46 : 60, 390 / (amount.length + 1));
  const toggle = !!onMode && <View style={s.modes}>
    {['Personal', 'Split'].map(option => <Pressable key={option} accessibilityRole="button" accessibilityLabel={option}
      accessibilityState={{ selected: mode === option }} onPress={() => onMode(option)}
      style={[s.mode, compact && { paddingHorizontal: 9 }, mode === option && s.active]}>
      <Icon name={option === 'Personal' ? 'account-outline' : 'account-group-outline'} size={18} />
      <Text style={s.actionText}>{option}</Text>
    </Pressable>)}
  </View>;
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={back}>
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}
          onLayout={event => setCompact(event.nativeEvent.layout.height < 700)}
          aria-hidden={!!sheet} accessibilityElementsHidden={!!sheet} importantForAccessibility={sheet ? 'no-hide-descendants' : 'auto'}
          pointerEvents={sheet || busy ? 'none' : 'auto'}>
          <View style={[s.header, compact && { paddingHorizontal: 6, paddingVertical: 2 }]}>
            <CloseButton onPress={back} />
            {compact && toggle ? toggle :
              <Text accessibilityRole="header" style={styles.section}>{editing ? 'Edit expense' : 'Add spend'}</Text>}
            {editing ? <View style={{ width: 46 }} /> : photo ?
              <Pressable accessibilityRole="button" accessibilityLabel="Review photo" onPress={() => openSheet('Receipt photo')}>
                <Image style={styles.iconButton} source={{ uri: 'data:image/jpeg;base64,' + photo.thumb }} />
              </Pressable> : <IconButton icon="camera-outline" label="Add photo" onPress={() => openSheet('Receipt photo')} />}
          </View>
          {!compact && toggle}
          {!editing && mode === 'Personal' && <RecentSpends userId={userId} items={deviceItems} onPick={row => { Keyboard.dismiss(); onRepeat(row); }} compact={compact} />}
          <View style={[s.main, compact && { paddingVertical: 4, gap: 1 }]}>
            <View style={s.amountRow}>
              <Text style={[s.rupee, { fontSize: amountSize * 0.66 }]}>₹</Text>
              <TextInput accessibilityLabel="Amount (₹)" value={amount} onChangeText={setAmount}
                style={[s.amount, { fontSize: amountSize, width: (Math.max(1, amount.length) * 0.59 + 0.18) * amountSize }]}
                placeholder="0" placeholderTextColor={colors.muted} inputMode="none" showSoftInputOnFocus={false}
                selectTextOnFocus selectionColor={colors.green} maxLength={11} />
            </View>
            <TextInput accessibilityLabel="Description" value={description} onChangeText={setDescription}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} returnKeyType="done"
              style={s.description} placeholder="What was it for?" placeholderTextColor={colors.muted} maxLength={100} />
            {!!photo && <Pressable accessibilityRole="button" onPress={() => openSheet('Receipt photo')} style={styles.withIcon}>
              <Icon name="image-outline" size={18} />
              <Text style={styles.small}>{mode === 'Personal' ? 'Private photo attached' :
                userId ? 'Photo visible to split participants' : 'Photo shared on split import'}</Text>
            </Pressable>}
            {children}
            {deleteAction}
          </View>
          <View style={s.toolbar}>
            <SpendAction title={dayLabel} label={'Change date, ' + dayLabel} icon="calendar-blank-outline"
              selected={date !== now} onPress={() => openSheet('Spend date')} />
            <SpendAction title={tag ? categoryLabel(tag) : required ? 'Category *' : 'Category'}
              label={'Category' + (required ? ', required' : '') + (tag ? ', ' + categoryLabel(tag) : '')}
              icon="tag-outline" onPress={() => openSheet('Category')} />
            {!!detailsLabel && <SpendAction title={detailsLabel} label={'Private details, ' + detailsLabel}
              icon="tune-variant" onPress={() => openSheet('Private details')} />}
          </View>
          <View style={[s.pad, compact && { gap: 4, paddingVertical: 6 }]}>
            {(!typing || Platform.OS === 'web') && <Keypad onKey={key => setAmount(previous => amountKey(previous, key))} />}
            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            <Button title={busy ? 'Saving…' : saveLabel} disabled={busy} onPress={onSave} />
          </View>
        </ScrollView>
        {!!sheet && <View style={s.overlay} accessibilityViewIsModal>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={styles.flex} onPress={dismiss} />
          <View style={s.sheet}>
            <View style={styles.row}>
              <Text style={styles.section}>{sheet}</Text>
              <CloseButton onPress={dismiss} />
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.options}>
              {sheet === 'Spend date' && <DatePicker date={date} onPick={day => { setDate(day); dismiss(); }} />}
              {sheet === 'Category' && <>
                {mode === 'Split' && <Text style={styles.small}>Only you can see your category.</Text>}
                <CategoryField userId={userId} value={category} onChange={setCategory} onChoose={dismiss} />
                {!!tag && !required && <Button secondary title="Clear category" onPress={() => { setCategory(''); dismiss(); }} />}
              </>}
              {panel}
            </ScrollView>
            {!hideDone && sheet !== 'Spend date' && <Button title="Done" disabled={doneDisabled} onPress={() => { onDone?.(); dismiss(); }} />}
          </View>
        </View>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const s = StyleSheet.create({
  page: { flexGrow: 1, width: '100%', maxWidth: 480, alignSelf: 'center' },
  header: { paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modes: { flexDirection: 'row', backgroundColor: colors.wash, borderRadius: 28, padding: 3, alignSelf: 'center' },
  mode: { flexDirection: 'row', minHeight: 44, paddingHorizontal: 16, alignItems: 'center', gap: 6, borderRadius: 26 },
  active: { backgroundColor: colors.accent },
  recents: { flexDirection: 'row', marginHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  recent: { maxWidth: 148, alignItems: 'center', justifyContent: 'center', padding: 8, minHeight: 62,
    borderRadius: 14, backgroundColor: colors.wash },
  recentText: { maxWidth: '100%' },
  main: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 12, gap: 4 },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  rupee: { color: colors.green, fontWeight: '500' },
  amount: { color: colors.ink, fontVariant: ['tabular-nums'], fontWeight: '700', textAlign: 'center', padding: 0, minHeight: 46 },
  description: { padding: 6, fontSize: 19, color: colors.ink, textAlign: 'center', minHeight: 44, width: '100%' },
  center: { textAlign: 'center' },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingBottom: 4 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, flexShrink: 1,
    minHeight: 44, paddingHorizontal: 7, borderRadius: 14 },
  actionText: { color: colors.green, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  pad: { backgroundColor: colors.wash, gap: 6, padding: 12, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  keyRow: { flexDirection: 'row', gap: 6 },
  key: { flex: 1, backgroundColor: '#fff', minHeight: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  digit: { color: colors.ink, fontSize: 22, fontWeight: '500', fontVariant: ['tabular-nums'] },
  overlay: { ...StyleSheet.absoluteFill, backgroundColor: '#0b241a66', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.paper, maxHeight: '94%', width: '100%', maxWidth: 480, alignSelf: 'center',
    borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 16, gap: 12 },
  options: { gap: 12, paddingBottom: 4 },
  week: { flexDirection: 'row' },
  day: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  today: { textDecorationLine: 'underline', fontWeight: '700', color: colors.green },
});
