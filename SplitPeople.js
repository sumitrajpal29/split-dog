import React, { useContext, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { UserError, userMessage } from './errors';
import { namedGroup, peopleFromInput } from './splitDirectory';
import { Directory } from './useSplitDirectory';
import { Button, Dialog, Field, Icon, IconButton, colors, money, moneyId, styles } from './ui';

function Balance({ amount, large }) {
  const color = amount > 0 ? '#16724f' : amount < 0 ? '#b63a31' : colors.muted;
  return <View style={large ? s.center : styles.trailing}>
    <Text style={[styles.small, { color }]}>{amount > 0 ? 'Owes you' : amount < 0 ? 'You owe' : 'Settled'}</Text>
    {amount !== 0 && <Text style={[large ? styles.heading : styles.label, { color }]}>{money(Math.abs(amount))}</Text>}
  </View>;
}

function DirectoryRow({ group, person, amount, onPress, detail }) {
  return <Pressable accessibilityRole="button" onPress={onPress}
    style={({ pressed }) => [styles.row, styles.listRow, pressed && styles.pressed]}>
    <View style={s.avatar}>{person ? <Text style={s.name}>{person.name.slice(0, 1).toUpperCase()}</Text> :
      <Icon name={group.kind === 'one_off' ? 'receipt' : 'account-group-outline'} />}</View>
    <View style={styles.flex}>
      <Text numberOfLines={1} style={styles.label}>{(group || person).name}</Text>
      {!!detail && <Text numberOfLines={1} style={styles.small}>{detail}</Text>}
    </View>
    <Balance amount={amount} /><Icon name="chevron-right" size={17} />
  </Pressable>;
}

function DirectoryWarning() {
  const { loading, error, retry } = useContext(Directory);
  if (loading) return <ActivityIndicator />;
  return error ? <View style={styles.field}>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
    <Button secondary title="Retry" onPress={retry} />
  </View> : null;
}

export function SplitLists({ onGroup, onPerson, open }) {
  const { groups, people, loading } = useContext(Directory);
  return <>
    <DirectoryWarning />
    <View>
      <View style={styles.row}>
        <Text style={styles.section}>Groups</Text>
        <View style={s.line}>
          <Button secondary title="Join" onPress={() => open('join')} />
          <IconButton label="New group" icon="plus" onPress={() => open('group')} />
        </View>
      </View>
      {groups.map(group => <DirectoryRow key={group.id} group={group} amount={group.balance}
        detail={group.members.length + ' members'} onPress={() => onGroup(group)} />)}
      {!loading && !groups.length && <Text style={styles.small}>Create a group for people you often split with.</Text>}
    </View>
    <View>
      <View style={styles.row}>
        <View style={s.line}><Text style={styles.section}>People</Text>
          {!!people.length && <Text style={styles.small}>Net balances</Text>}</View>
        <IconButton label="Add person" icon="plus" onPress={() => open('person')} />
      </View>
      {people.map(person => <DirectoryRow key={person.id} person={person} amount={person.balance}
        detail={person.ledgers.length ? 'Latest · ' + person.ledgers[0].group.name : 'No splits yet'} onPress={() => onPerson(person.id)} />)}
      {!loading && !people.length && <Text style={styles.small}>Add a person here or split a bill directly.</Text>}
    </View>
  </>;
}

export function PersonDetail({ person, onGroup }) {
  return <>
    <View style={styles.summary}><Balance amount={person.balance} large /></View>
    <Text style={styles.section}>Splits with {person.name}</Text>
    {!person.ledgers.length && <Text style={styles.small}>Tap + to add your first split together.</Text>}
    {person.ledgers.map(({ group, balance }) => <DirectoryRow key={group.id} group={group}
      detail={group.kind === 'one_off' ? 'Direct split' : 'Group balance'} amount={balance} onPress={() => onGroup(group)} />)}
  </>;
}

function ChoiceRow({ title, rows, selected, onSelect, onAdd, addLabel }) {
  const ref = useRef(null);
  const offset = useRef(0);
  const { width } = useWindowDimensions();
  const counts = new Map();
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  const [contentWidth, setContentWidth] = useState(0);
  const [rowWidth, setRowWidth] = useState(0);
  const arrows = Platform.OS === 'web' && width >= 700 && contentWidth > rowWidth - (onAdd ? 54 : 0);
  const move = n => ref.current?.scrollTo({ x: Math.max(0, offset.current + n * 190), animated: true });
  return <View style={styles.field}>
    <Text style={styles.label}>{title}</Text>
    <View style={s.line} onLayout={e => setRowWidth(e.nativeEvent.layout.width)}>
      {arrows && <IconButton label={'Newer ' + title} icon="chevron-left" onPress={() => move(-1)} />}
      <ScrollView horizontal ref={ref} keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
        onContentSizeChange={w => setContentWidth(w)}
        onScroll={e => { offset.current = e.nativeEvent.contentOffset.x; }} scrollEventThrottle={32}
        contentContainerStyle={s.line}>
        {rows.map(row => {
          const checked = selected.includes(row.id);
          const context = row.ledgers?.[0]?.group.name ?? row.members?.slice(0, 2).map(m => m.name).join(', ');
          const label = counts.get(row.name) > 1 && context ? row.name + ' · ' + context : row.name;
          return <Pressable accessibilityRole="button" accessibilityState={{ selected: checked }} key={row.id}
            accessibilityLabel={label} onPress={() => onSelect(row)} style={[s.choice, checked && s.checked]}>
            <Icon size={17} name={checked ? 'check-circle' : row.members ? 'account-group-outline' : 'account-outline'} />
            <Text numberOfLines={1} style={s.name}>{label}</Text>
          </Pressable>;
        })}
        {!rows.length && <Pressable onPress={onAdd} style={s.empty}>
          <Text style={styles.small}>{addLabel}</Text>
        </Pressable>}
      </ScrollView>
      {arrows && <IconButton label={'Older ' + title} icon="chevron-right" onPress={() => move(1)} />}
      {!!onAdd && <IconButton label={addLabel} icon="plus" onPress={onAdd} />}
    </View>
  </View>;
}

export function DirectoryForm({ type, group, onSaved, onCancel, initial = [] }) {
  const directory = useContext(Directory);
  const [name, setName] = useState(group?.name ?? '');
  const [names, setNames] = useState('');
  const [people, setPeople] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [id] = useState(moneyId);
  const editing = type === 'rename';
  const creating = type === 'group';
  async function save() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (editing) {
        if (!name.trim()) throw new UserError('Enter a name.');
        await directory.rename(group, name.trim());
        onSaved(name.trim());
      } else if (creating) {
        const extras = names.trim() ? peopleFromInput(names, moneyId) : [];
        const record = { ...namedGroup(name, [...people, ...extras], moneyId), id };
        const saved = await directory.createGroup(record);
        onSaved(saved.id ?? saved);
      } else {
        const additions = peopleFromInput(names, moneyId);
        await directory.addPeople(additions);
        onSaved(additions);
      }
    } catch (issue) { setError(userMessage(issue, 'group')); }
    finally { setBusy(false); }
  }
  return <View style={s.form}>
    {(creating || editing) && <Field label="Group name" placeholder="Weekend trip" value={name} onChangeText={setName} />}
    {creating && !!directory.people.length && <ChoiceRow title="People" rows={directory.people}
      selected={people.map(p => p.id)} onSelect={p => setPeople(toggle(people, p))} />}
    {!editing && <>
      <Field label={creating ? 'Other people' : 'Name'} placeholder="Ravi, Ananya" value={names} maxLength={500}
        onChangeText={setNames} autoFocus={!creating} />
      <Text style={styles.small}>Separate new names with commas. You’re already included.</Text>
    </>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button disabled={busy} title={editing ? 'Save name' : creating ? 'Create group' : 'Add person'} onPress={save} />
    {!!onCancel && <Button disabled={busy} secondary title="Cancel" onPress={onCancel} />}
  </View>;
}

function toggle(people, person) {
  return people.some(p => p.id === person.id) ? people.filter(p => p.id !== person.id) : [...people, person];
}

export function ParticipantPicker({ chosen, people, onChoose, onPeople, adding, setAdding }) {
  const directory = useContext(Directory);
  if (adding) return <DirectoryForm type={adding} initial={people} onCancel={() => setAdding(null)}
    onSaved={value => {
      setAdding(null);
      if (adding === 'group') onChoose(value);
      else onPeople([...people, ...value]);
    }} />;
  return <>
    <DirectoryWarning />
    <ChoiceRow title="Groups" rows={directory.groups} selected={[chosen]} addLabel="New group"
      onSelect={g => onChoose(chosen === g.id ? null : g.id)} onAdd={() => setAdding('group')} />
    <ChoiceRow title="People" rows={directory.people} selected={people.map(p => p.id)} addLabel="Add person"
      onSelect={p => onPeople(toggle(people, p))} onAdd={() => setAdding('person')} />
    <Text style={styles.small}>{chosen ? 'Group selected. Tap the split method to adjust shares.'
      : people.length ? ['You', ...people.map(p => p.name)].join(' · ') : 'Choose a group or tap one or more people.'}</Text>
  </>;
}

export function DirectoryDialog({ type, group, onSaved, onClose }) {
  return <Dialog title={type === 'rename' ? 'Rename group' : type === 'group' ? 'New group' : 'New person'} onClose={onClose}>
    <DirectoryForm {...{ type, group, onSaved }} />
  </Dialog>;
}

const s = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  form: { gap: 12 },
  empty: { minHeight: 44, justifyContent: 'center' },
  center: { alignItems: 'center', paddingVertical: 8 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.wash, alignItems: 'center', justifyContent: 'center' },
  choice: { flexDirection: 'row', gap: 5, alignItems: 'center', minHeight: 46, maxWidth: 170, paddingHorizontal: 12,
    borderRadius: 18, backgroundColor: colors.wash },
  checked: { backgroundColor: colors.accent },
  name: { fontSize: 15, fontWeight: '600', color: colors.green, flexShrink: 1 },
});
