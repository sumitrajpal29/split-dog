import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { balancesFor, parseMoney, splitAmount, suggestPayments } from './ledger.js';
import { getSupabaseStatus } from './supabaseStatus.js';
import { supabase, watchSession } from './supabaseClient';

const storageKey = 'split-dog-ledger-v1';
const ink = '#202719';
const muted = '#606956';
const paper = '#f7f8f1';
const accent = '#d4ef91';
const outline = '#dce2d2';
const nextId = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
const money = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount / 100);
const dateFor = timestamp => new Date(timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function Button({ title, onPress, secondary = false, disabled = false }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [
    styles.button, secondary && styles.secondary, (pressed || disabled) && styles.pressed,
  ]}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}

function Chips({ choices, selected, onSelect }) {
  return <View style={styles.wrap}>{choices.map(({ id, label }) => (
    <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: selected.includes(id) }}
      onPress={() => onSelect(id)} style={[styles.chip, selected.includes(id) && styles.selected]}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  ))}</View>;
}

function Field({ label, value, onChangeText, numeric, placeholder, maxLength = 100, ...inputProps }) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={onChangeText}
      placeholder={placeholder} placeholderTextColor={muted} inputMode={numeric ? 'decimal' : 'text'} maxLength={maxLength} {...inputProps} />
  </View>;
}

function Dialog({ title, onClose, children }) {
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <View style={styles.row}><Text style={styles.heading}>{title}</Text><Button title="Cancel" secondary onPress={onClose} /></View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

function GroupForm({ onSave, onClose }) {
  const [name, setName] = useState('');
  const [people, setPeople] = useState('');
  const [error, setError] = useState('');
  function save() {
    const names = people.split(',').map(person => person.trim()).filter(Boolean);
    if (!name.trim() || names.length < 2 || new Set(names.map(person => person.toLowerCase())).size !== names.length) {
      setError('Enter a group name and at least two distinct member names.');
      return;
    }
    onSave({ id: nextId(), name: name.trim(), members: names.map(person => ({ id: nextId(), name: person })), entries: [] });
  }
  return <Dialog title="New group" onClose={onClose}>
    <Field label="Group name" value={name} onChangeText={setName} placeholder="Weekend trip" />
    <Field label="Members (separate names with commas)" value={people} maxLength={500} onChangeText={setPeople} placeholder="Ananya, Ravi, Meera" />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Create group" onPress={save} />
  </Dialog>;
}

function ExpenseForm({ group, entry, onSave, onClose }) {
  const [description, setDescription] = useState(entry?.description ?? '');
  const [amount, setAmount] = useState(entry ? (entry.amount / 100).toFixed(2) : '');
  const [payer, setPayer] = useState(entry?.payer ?? group.members[0].id);
  const [mode, setMode] = useState(entry?.mode ?? 'Equal');
  const [participants, setParticipants] = useState(entry?.shares.map(share => share.member) ?? group.members.map(member => member.id));
  const [values, setValues] = useState(entry?.values ?? {});
  const [error, setError] = useState('');
  const choices = group.members.map(member => ({ id: member.id, label: member.name }));
  function save() {
    const total = parseMoney(amount);
    if (!description.trim() || total > 1000000000) {
      setError('Enter a description and an amount up to ₹1,00,00,000.');
      return;
    }
    try {
      const ordered = group.members.map(member => member.id).filter(id => participants.includes(id));
      const shares = splitAmount(total, mode, ordered, values);
      onSave({ id: entry?.id ?? nextId(), kind: 'expense', createdAt: entry?.createdAt ?? Date.now(),
        description: description.trim(), amount: total, payer, shares, mode, values });
    } catch (reason) {
      setError(reason.message);
    }
  }
  return <Dialog title={entry ? 'Edit expense' : 'Add expense'} onClose={onClose}>
    <Field label="Description" value={description} onChangeText={setDescription} placeholder="Dinner" />
    <Field label="Amount (₹)" value={amount} onChangeText={setAmount} numeric />
    <Text style={styles.label}>Paid by</Text>
    <Chips choices={choices} selected={[payer]} onSelect={setPayer} />
    <Text style={styles.label}>Split between</Text>
    <Chips choices={choices} selected={participants} onSelect={id => setParticipants(previous =>
      previous.includes(id) ? previous.filter(person => person !== id) : [...previous, id])} />
    <Text style={styles.label}>Split method</Text>
    <Chips choices={['Equal', 'Exact', 'Percent'].map(id => ({ id, label: id }))} selected={[mode]} onSelect={setMode} />
    {mode !== 'Equal' && choices.filter(choice => participants.includes(choice.id)).map(({ id, label }) =>
      <Field key={id} label={label + (mode === 'Exact' ? ' (₹)' : ' (%)')} numeric value={values[id] ?? ''}
        onChangeText={value => setValues(previous => ({ ...previous, [id]: value }))} />)}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Save expense" onPress={save} />
  </Dialog>;
}

function PaymentForm({ group, payment, onSave, onClose }) {
  const [amount, setAmount] = useState((payment.amount / 100).toFixed(2));
  const [error, setError] = useState('');
  const member = id => group.members.find(person => person.id === id).name;
  function save() {
    const units = parseMoney(amount);
    if (!Number.isSafeInteger(units) || units <= 0 || units > payment.amount) {
      setError('Enter an amount up to ' + money(payment.amount) + '.');
      return;
    }
    onSave({ ...payment, amount: units, id: nextId(), kind: 'payment', createdAt: Date.now() });
  }
  return <Dialog title="Record repayment" onClose={onClose}>
    <Text style={styles.body}>{member(payment.from)} paid {member(payment.to)}</Text>
    <Field label="Amount (₹)" value={amount} onChangeText={setAmount} numeric />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Record repayment" onPress={save} />
  </Dialog>;
}

function SignInForm({ onClose }) {
  const [email, setEmail] = useState('');
  const [destination, setDestination] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    const address = email.trim();
    if (!destination && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Enter your email address.');
      return;
    }
    if (destination && !/^\d{6,10}$/.test(code.trim())) {
      setError('Enter the numeric code from your email.');
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      if (destination) {
        const { data, error: issue } = await supabase.auth.verifyOtp({
          email: destination, token: code.trim(), type: 'email',
        });
        if (issue) throw issue;
        if (data.session) onClose();
        else setError('Could not start a session. Request a new code and try again.');
      } else {
        const { error: issue } = await supabase.auth.signInWithOtp({ email: address });
        if (issue) throw issue;
        setDestination(address);
      }
    } catch (issue) {
      setError(issue.message || 'Something went wrong. Please try again.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <Dialog title="Sign in" onClose={onClose}>
    {destination ? <>
      <Text style={styles.body}>Enter the code sent to {destination}.</Text>
      <Field label="Email code" value={code} onChangeText={setCode} inputMode="numeric"
        autoComplete="one-time-code" maxLength={10} editable={!pending} />
    </> : <Field label="Email address" value={email} onChangeText={setEmail} inputMode="email"
      autoComplete="email" autoCapitalize="none" autoCorrect={false} maxLength={254} editable={!pending} />}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title={destination ? 'Verify code' : 'Send code'} onPress={submit} disabled={pending} />
    {!!destination && <Button title="Request a new code" secondary disabled={pending}
      onPress={() => { setDestination(''); setCode(''); setError(''); }} />}
  </Dialog>;
}

function Account() {
  const [session, setSession] = useState(undefined);
  const [showSignIn, setShowSignIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => watchSession(setSession), []);

  if (!supabase) return null;

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError('');
    try {
      const { error: issue } = await supabase.auth.signOut({ scope: 'local' });
      if (issue) throw issue;
    } catch (issue) {
      setError(issue.message || 'Could not sign out. Please try again.');
    } finally {
      setSigningOut(false);
    }
  }

  return <View style={styles.card}>
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.label}>Account</Text>
        <Text style={styles.small}>{session === undefined ? 'Checking session…' : session?.user.email ?? 'Signed out'}</Text>
      </View>
      {session ? <Button title="Sign out" secondary onPress={signOut} disabled={signingOut} />
        : <Button title="Sign in" secondary onPress={() => setShowSignIn(true)} disabled={session === undefined} />}
    </View>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {showSignIn && <SignInForm onClose={() => setShowSignIn(false)} />}
  </View>;
}

function DatabaseStatus() {
  const [status, setStatus] = useState(null);
  const request = useRef(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  async function check() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus('Checking database…');
    const timeout = setTimeout(() => controller.abort(), 10000);
    const result = await getSupabaseStatus(controller.signal);
    clearTimeout(timeout);
    if (request.current === controller) setStatus(result);
  }

  return <View style={styles.card}>
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.label}>Supabase</Text>
        <Text accessibilityLiveRegion="polite" style={styles.small}>{status ?? 'Check your database connection.'}</Text>
      </View>
      <Button title="Check connection" secondary onPress={check} />
    </View>
  </View>;
}

function Ledger() {
  const [groups, setGroups] = useState(null);
  const [active, setActive] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const writing = useRef(false);
  useEffect(() => { void load(); }, []);
  async function load() {
    setLoading(true);
    setError('');
    try {
      const raw = await AsyncStorage.getItem(storageKey);
      setGroups(raw ? JSON.parse(raw) : []);
    } catch {
      setError('Could not load your groups from this device.');
    } finally {
      setLoading(false);
    }
  }
  async function persist(next, nextActive = active) {
    if (writing.current) return;
    writing.current = true;
    try {
      await AsyncStorage.setItem(storageKey, JSON.stringify(next));
      setGroups(next);
      setActive(nextActive);
      setError('');
      setDialog(null);
    } catch {
      setDialog(null);
      setError('Could not save your change. Please try again.');
    } finally {
      writing.current = false;
    }
  }
  if (loading) return <ActivityIndicator style={styles.safe} />;
  if (!groups) return <SafeAreaView style={styles.safe}><View style={styles.content}>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text><Button title="Try again" onPress={load} />
  </View></SafeAreaView>;
  const group = groups.find(item => item.id === active);
  const balances = group ? balancesFor(group) : {};
  const payments = suggestPayments(balances);
  const member = id => group.members.find(person => person.id === id).name;
  function saveEntry(entry) {
    const entries = group.entries.some(item => item.id === entry.id)
      ? group.entries.map(item => item.id === entry.id ? entry : item) : [entry, ...group.entries];
    void persist(groups.map(item => item.id === group.id ? { ...item, entries } : item));
  }
  return <SafeAreaView style={styles.safe}>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.row}><Text style={styles.brand}>Split Dog</Text>{group &&
        <Button title="All groups" onPress={() => setActive(null)} secondary />}</View>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {group ? <>
        <View style={styles.hero}>
          <Text style={styles.heading}>{group.name}</Text>
          <Text style={styles.body}>{group.members.length} members · INR</Text>
          <Button title="+ Add expense" onPress={() => setDialog({ type: 'expense' })} />
        </View>
        <Text style={styles.section}>Balances</Text>
        <View style={styles.card}>{group.members.map(person => <View key={person.id} style={styles.row}>
          <Text style={[styles.body, styles.flex]}>{person.name}</Text>
          <Text style={styles.label}>{balances[person.id] > 0 ? 'Gets ' : balances[person.id] < 0 ? 'Owes ' : ''}
            {money(Math.abs(balances[person.id]))}</Text>
        </View>)}</View>
        <Text style={styles.section}>Suggested repayments</Text>
        <View style={styles.card}>{payments.length ? payments.map(payment => <View key={payment.from + payment.to} style={styles.row}>
          <View style={styles.flex}><Text style={styles.body}>{member(payment.from)} → {member(payment.to)}</Text>
            <Text style={styles.label}>{money(payment.amount)}</Text></View>
          <Button title="Record" onPress={() => setDialog({ type: 'payment', payment })} secondary />
        </View>) : <Text style={styles.body}>Everyone is settled up.</Text>}</View>
        <Text style={styles.section}>Activity</Text>
        <View style={styles.card}>{group.entries.length ? group.entries.map(entry => <View style={styles.row} key={entry.id}>
          <View style={styles.flex}>
            <Text style={styles.label}>{entry.kind === 'expense' ? entry.description : 'Repayment'}</Text>
            <Text style={styles.small}>{entry.kind === 'expense' ? 'Paid by ' + member(entry.payer)
              : member(entry.from) + ' → ' + member(entry.to)} · {dateFor(entry.createdAt)}</Text>
            <Text style={styles.body}>{money(entry.amount)}</Text>
          </View>
          {entry.kind === 'expense' && <Button title="Edit" secondary onPress={() => setDialog({ type: 'expense', entry })} />}
        </View>) : <Text style={styles.body}>Your expenses and repayments will appear here.</Text>}</View>
      </> : <>
        <View style={styles.hero}>
          <Text style={styles.heading}>Shared expenses</Text>
          <Text style={styles.body}>Create a group for a trip, a household, or a night out.</Text>
          <Button title="+ New group" onPress={() => setDialog({ type: 'group' })} />
        </View>
        <Account />
        <DatabaseStatus />
        <Text style={styles.section}>Your groups</Text>
        {groups.length ? groups.map(item => <Pressable accessibilityRole="button" key={item.id} style={styles.card} onPress={() => setActive(item.id)}>
          <View style={styles.row}><View style={styles.flex}><Text style={styles.label}>{item.name}</Text>
            <Text style={styles.small}>{item.members.length} members · INR</Text></View><Text style={styles.label}>→</Text></View>
        </Pressable>) : <View style={styles.card}><Text style={styles.body}>You haven’t created a group yet.</Text></View>}
      </>}
    </ScrollView>
    {dialog?.type === 'group' && <GroupForm onClose={() => setDialog(null)} onSave={item => persist([...groups, item], item.id)} />}
    {dialog?.type === 'expense' && <ExpenseForm group={group} entry={dialog.entry} onClose={() => setDialog(null)} onSave={saveEntry} />}
    {dialog?.type === 'payment' && <PaymentForm group={group} payment={dialog.payment} onClose={() => setDialog(null)} onSave={saveEntry} />}
  </SafeAreaView>;
}

export default function App() {
  return <SafeAreaProvider><Ledger /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: paper },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 22, gap: 16, paddingBottom: 40 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  flex: { flex: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  brand: { color: ink, fontWeight: '900', fontSize: 24, letterSpacing: -1 },
  heading: { color: ink, fontSize: 30, fontWeight: '800', letterSpacing: -0.8, flexShrink: 1 },
  section: { color: ink, fontSize: 19, fontWeight: '800' },
  label: { color: ink, fontSize: 15, fontWeight: '700' },
  body: { color: ink, fontSize: 15, lineHeight: 22 },
  small: { color: muted, fontSize: 13, lineHeight: 20 },
  hero: { backgroundColor: '#e7eddb', padding: 20, borderRadius: 22, gap: 12, alignItems: 'flex-start' },
  card: { backgroundColor: '#fff', padding: 16, borderColor: outline, borderWidth: 1, borderRadius: 16, gap: 16 },
  button: { minHeight: 44, backgroundColor: accent, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 12 },
  secondary: { backgroundColor: '#eef2e7' },
  pressed: { opacity: 0.7 },
  buttonText: { color: ink, fontSize: 14, fontWeight: '800' },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: outline, borderRadius: 12, backgroundColor: '#fff' },
  selected: { backgroundColor: accent, borderColor: '#a8c36b' },
  field: { gap: 6 },
  input: { borderWidth: 1, borderColor: outline, borderRadius: 12, minHeight: 48, paddingHorizontal: 12, backgroundColor: '#fff', fontSize: 16, color: ink },
  error: { fontSize: 14, color: '#9e2520' },
});
