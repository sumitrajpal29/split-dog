import { CategoryField, rememberCategory } from './CategoryField';
import { categoryKey, categoryLabel, tabs, visibleTabs } from './categories';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Clipboard, AppState, ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { balancesFor, parseMoney, splitAmount, suggestPayments } from './ledger.js';
import { getSupabaseStatus } from './supabaseStatus.js';
import { clientForAccount, supabase, watchSession } from './supabaseClient';
import { resumeGoogleSignIn, signInWithGoogle } from './googleAuth';
import { deleteGroupExpense, deletePersonalExpense, splitForEdit, readMonthlyRecap, savePersonalExpense, watchLedger } from './ledgerStore.js';

import { reconcileReminders, saveDays, selectedDays, supportsReminders } from './cardReminders';

import { money, dateFor, moneyId, today, Button, CloseButton, Chips, Dialog, Field, styles } from './ui';
import { FinanceTools } from './FinanceTools';
import { changeGuestPersonal, addGuestItem, guestItems, writeGuestEntry } from './guestStore';
import { GuestImports, JoinGroup } from './GuestTransfers';
import { inviteCode } from './invitations';
import { PersonalHistory, PersonalOverview } from './PersonalHistory';
import { CloudDetail, PrivateNote, useSave, DeleteExpense, SplitHistory, QuickAdd, CloudLedgers, PendingSync, SplitRow, SplitSummary } from './SplitFlows';


function GroupForm({ onSave, onClose }) {
  const [name, setName] = useState('');
  const [people, setPeople] = useState('');
  const [error, setError] = useState('');
  const [id]=useState(moneyId);
  const [busy,setBusy]=useState(false);
  async function save() {
    if(busy)return;
    const names = people.split(',').map(person => person.trim()).filter(Boolean);
    names.unshift('You');
    if (!name.trim() || names.length < 2 || new Set(names.map(person => person.toLowerCase())).size !== names.length) {
      setError('Enter a group name and at least two distinct member names.');
      return;
    }
    setBusy(true);
    try {
      const members = names.map(person => ({id:moneyId(), name:person}));
      await onSave({id, name:name.trim(), self:members[0].id, members, entries:[]});
    }
    catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  return <Dialog title="New group" onClose={onClose}>
    <Field label="Group name" value={name} onChangeText={setName} placeholder="Weekend trip" />
    <Field label="Other people (separate names with commas)" value={people} maxLength={500} onChangeText={setPeople} placeholder="Ananya, Ravi, Meera" />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Create group" disabled={busy} onPress={save} />
  </Dialog>;
}

function ExpenseForm({ group, entry, onSave, onDelete, onClose }) {
  const [category, setCategory] = useState(entry?.category ?? "");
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
      onSave({ id: entry?.id ?? moneyId(), kind: 'expense', createdAt: entry?.createdAt ?? Date.now(), spentOn: entry?.spentOn,
        category: categoryKey(category), description: description.trim(), amount: total, payer, shares, mode, values });
      void rememberCategory(null, category);
    } catch (reason) {
      setError(reason.message);
    }
  }
  return <Dialog title={entry ? 'Edit expense' : 'Add expense'} onClose={onClose}>
    <Field label="Description" value={description} onChangeText={setDescription} placeholder="Dinner" />
    <Field label="Amount (₹)" value={amount} onChangeText={setAmount} numeric />
    <CategoryField value={category} onChange={setCategory} />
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
    <DeleteExpense shared entry={entry} onDelete={onDelete} />
  </Dialog>;
}

function PaymentForm({ group, payment, onSave, onClose, upi }) {
  const [amount, setAmount] = useState((payment.amount / 100).toFixed(2));
  const [error, setError] = useState('');
  const member = id => group.members.find(person => person.id === id).name;
  function save() {
    const units = parseMoney(amount);
    if (!Number.isSafeInteger(units) || units <= 0 || units > payment.amount) {
      setError('Enter an amount up to ' + money(payment.amount) + '.');
      return;
    }
    onSave({ ...payment, amount: units, id: moneyId(), kind: 'payment', createdAt: Date.now() });
  }
  return <Dialog title="Record repayment" onClose={onClose}>
    <Text style={styles.body}>{member(payment.from)} paid {member(payment.to)}</Text>
    <Field label="Amount (₹)" value={amount} onChangeText={setAmount} numeric />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {upi && group.self===payment.to && <><Text selectable style={styles.body}>{upi}</Text><Button secondary title="Copy payment details"
      onPress={()=>Clipboard.setString(member(payment.to)+' · '+upi+' · ₹'+amount)} /></>}
    <Button title="Record repayment" onPress={save} />
  </Dialog>;
}

function SignInForm({ onClose }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      if (!supabase) throw Error('Connect a Supabase project to enable sign-in.');
      await signInWithGoogle();
    } catch (issue) {
      setError(issue.message || 'Could not sign in with Google. Try again.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <Dialog title="Sign in" onClose={() => { if (!inFlight.current) onClose(); }}>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Continue with Google" onPress={submit} disabled={pending} />
  </Dialog>;
}

function Account({ session, onClose }) {
  const [connection,setConnection]=useState(false);
  const [showSignIn, setShowSignIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');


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

  if (showSignIn) return <SignInForm onClose={() => setShowSignIn(false)} />;
  return <Dialog title="Account & sync" onClose={onClose}>
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.label}>Account</Text>
        <Text style={styles.small}>{session === undefined ? 'Checking session…' : (session?.user.email || session?.user.phone || 'Signed out')}</Text>
      </View>
      {session ? <Button title="Sign out" secondary onPress={signOut} disabled={signingOut} />
        : <Button title="Sign in" secondary onPress={() => setShowSignIn(true)} disabled={session === undefined} />}
    </View>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Connection status" secondary onPress={()=>setConnection(!connection)} />
    {connection && <DatabaseStatus />}
  </Dialog>;
}

function MoneyScreen({ userId, onClose }) {
  const [accounts, setAccounts] = useState([]);
  const [statements, setStatements] = useState([]);
  const [monthlySpending, setMonthlySpending] = useState('0');
  const [limit, setLimit] = useState(20);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null);
  const [revision, setRevision] = useState(0);
  const viewingLoans = ['Loans', 'Finance'].includes(form?.action);
  useEffect(() => {
    if (viewingLoans) return;
    let current = true;
    let generation = 0;
    async function refresh() {
      const request = ++generation;
      try {
        const [balances, bills, recap] = await Promise.all([
          supabase.from('money_account_balances').select('id,name,kind,balance_paise').eq('owner_id', userId).order('name').order('id'),
          supabase.from('card_statement_balances').select('id,card_id,issued_on,due_on,remaining_paise,billed_paise')
            .eq('owner_id', userId).order('issued_on', { ascending: false }).order('id').limit(limit + 1),
          readMonthlyRecap(supabase, today()),
        ]);
        if (balances.error || bills.error) throw balances.error ?? bills.error;
        if (current && request === generation) {
          setAccounts(balances.data);
          setStatements(bills.data);
          if (supportsReminders) void reconcileReminders(supabase, userId).catch(() => {});
          setMonthlySpending(recap.spending_paise);
          setReady(true);
          setError('');
        }
      } catch (issue) {
        if (current && request === generation) setError(issue.message || 'Could not load accounts.');
      }
    }
    void refresh();
    const stop = watchLedger(supabase, { userId }, refresh);
    return () => { current = false; stop(); };
  }, [userId, revision, limit, viewingLoans]);

  if (form?.action === 'Finance') return <FinanceTools userId={userId} accounts={accounts} onClose={() => { setForm(null); setRevision(n => n + 1); }} />;
  if (form?.action === 'Reminders') return <CardReminderForm bill={form.bill} userId={userId} onClose={() => setForm(null)} />;
  if (form?.action === 'Loans') return <LoanScreen accounts={accounts} userId={userId}
    onClose={() => { setForm(null); setRevision(n => n + 1); }} />;
  if (form) return <MoneyForm key={form.action + (form.bill?.id ?? '')} {...form} accounts={accounts} userId={userId}
    onClose={() => setForm(null)} onSaved={() => { setForm(null); setRevision(n => n + 1); }} />;
  return <Dialog title="Money" onClose={onClose}>
    {!!error && <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="Retry" onPress={() => setRevision(n => n + 1)} /></>}
    {!ready && !error && <ActivityIndicator />}
    {ready && <>
      <Text style={styles.section}>Spent this month</Text>
      <Text style={styles.heading}>{money(Number(monthlySpending))}</Text>
      <Text style={styles.small}>Personal expenses, your shares of synced splits, and paid loan charges</Text>
      <Text style={styles.section}>Your accounts</Text>
      {accounts.map(account => <View key={account.id} style={styles.row}>
        <Text style={[styles.body, styles.flex]}>{account.name} · {account.kind}</Text>
        <Text style={styles.label}>{money(Number(account.balance_paise))}{account.kind === 'card' ? ' owed' : ''}</Text>
      </View>)}
      <Button title="Budget, assets and investments" secondary onPress={() => setForm({ action: 'Finance' })} />
      <Button title="Add account" secondary onPress={() => setForm({ action: 'Account' })} />
      <Button title="Loans and EMIs" secondary onPress={() => setForm({ action: 'Loans' })} />
      <Button title="Add personal purchase" onPress={() => setForm({ action: 'Purchase' })} />
      {accounts.some(a => a.kind !== 'card') && accounts.length > 1 &&
        <Button title="Transfer between accounts" secondary onPress={() => setForm({ action: 'Transfer' })} />}
      {accounts.some(a => a.kind === 'card') &&
        <Button title="Add card statement" secondary onPress={() => setForm({ action: 'Statement' })} />}
      {statements.length > 0 && <Text style={styles.section}>Card statements</Text>}
      {statements.slice(0, limit).map(bill => <View key={bill.id} style={styles.card}>
        <Text style={styles.label}>{accounts.find(a => a.id === bill.card_id)?.name} · Due {bill.due_on}</Text>
        <Text style={styles.body}>{money(Number(bill.remaining_paise))} remaining of {money(Number(bill.billed_paise))}</Text>
        {Number(bill.remaining_paise) > 0 && supportsReminders &&
          <Button title="Payment reminders" secondary onPress={() => setForm({ action: 'Reminders', bill })} />}
        {Number(bill.remaining_paise) === 0 && <Text style={styles.label}>Paid</Text>}
        {Number(bill.remaining_paise) > 0 && (accounts.some(a => a.kind !== 'card')
          ? <Button title="Record payment" onPress={() => setForm({ action: 'Payment', bill })} />
          : <Text style={styles.small}>Add a cash or bank account to record a payment.</Text>)}
      </View>)}
      {statements.length > limit && <Button title="Older statements" secondary onPress={() => setLimit(n => n + 20)} />}
    </>}
  </Dialog>;
}

function LoanScreen({ accounts, userId, onClose }) {
  const [loans, setLoans] = useState([]);
  const [items, setItems] = useState([]);
  const [paid, setPaid] = useState(false);
  const [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null);
  useEffect(() => {
    let current = true;
    let version = 0;
    setReady(false);
    async function refresh() {
      const request = ++version;
      try {
        let query = supabase.from('loan_installments').select('id,loan_id,due_on,principal_paise,charges_paise,paid_on')
          .eq('owner_id', userId);
        query = paid ? query.not('paid_on', 'is', null).order('paid_on', { ascending: false }) : query.is('paid_on', null).order('due_on');
        const [balances, entries] = await Promise.all([
          supabase.from('loan_balances').select('id,name,remaining_paise').eq('owner_id', userId).order('name').order('id'),
          query.order('id').limit(limit + 1),
        ]);
        if (balances.error || entries.error) throw balances.error ?? entries.error;
        if (current && request === version) {
          setLoans(balances.data);
          setItems(entries.data);
          setReady(true);
          setError('');
        }
      } catch (issue) {
        if (current && request === version) setError(issue.message || 'Could not load loans.');
      }
    }
    void refresh();
    const stop = watchLedger(supabase, { userId }, refresh);
    return () => { current = false; stop(); };
  }, [userId, paid, limit, revision]);

  const funding = accounts.filter(a => a.kind !== 'card');
  if (form) return <LoanForm {...form} accounts={funding} onClose={() => setForm(null)}
    onSaved={() => { setForm(null); setRevision(n => n + 1); }} />;
  return <Dialog title="Loans and EMIs" onClose={onClose}>
    {!!error && <><Text style={styles.error} accessibilityRole="alert">{error}</Text>
      <Button title="Retry" onPress={() => setRevision(n => n + 1)} /></>}
    {!ready && !error && <ActivityIndicator />}
    {ready && <>
      {loans.map(loan => <View key={loan.id} style={styles.card}>
        <Text style={styles.label}>{loan.name}</Text>
        <Text style={styles.body}>{money(Number(loan.remaining_paise))} principal remaining</Text>
        {Number(loan.remaining_paise) > 0 && <Button secondary title="Schedule EMI" onPress={() => setForm({ loan })} />}
      </View>)}
      <Button title="Add loan" onPress={() => setForm({})} />
      <Chips choices={[{ id: 'due', label: 'Upcoming and overdue' }, { id: 'paid', label: 'Paid' }]}
        selected={[paid ? 'paid' : 'due']} onSelect={id => { setPaid(id === 'paid'); setLimit(20); }} />
      {!items.length && <Text style={styles.small}>{paid ? 'No payments recorded.' : 'No installments due.'}</Text>}
      {items.slice(0, limit).map(item => {
        const loan = loans.find(l => l.id === item.loan_id);
        return <View key={item.id} style={styles.card}>
          <Text style={styles.label}>{loan?.name} · {item.paid_on ? 'Paid ' + item.paid_on : 'Due ' + item.due_on}</Text>
          <Text style={styles.body}>{money(item.principal_paise)} principal + {money(item.charges_paise)} interest and fees</Text>
          {!item.paid_on && (funding.length
            ? <Button title="Record EMI payment" onPress={() => setForm({ loan, item })} />
            : <Text style={styles.small}>Add a bank or cash account in Money to record a payment.</Text>)}
        </View>;
      })}
      {items.length > limit && <Button secondary title="Show more" onPress={() => setLimit(n => n + 20)} />}
    </>}
  </Dialog>;
}

function LoanForm({ accounts, loan, item, onSaved, onClose }) {
  const [id] = useState(moneyId);
  const [name, setName] = useState('');
  const [principal, setPrincipal] = useState('');
  const [charges, setCharges] = useState('0');
  const [date, setDate] = useState(today);
  const [account, setAccount] = useState(item ? accounts[0]?.id : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const accountChoices = accounts.filter(a => item || a.kind === 'bank').map(a => ({ id: a.id, label: a.name }));
  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const parsedDate = new Date(date + 'T00:00:00Z');
      if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) throw Error('Enter a date as YYYY-MM-DD.');
      let result;
      if (item) {
        result = await supabase.rpc('pay_installment', { p_id: item.id, p_account: account, p_paid_on: date });
      } else {
        const amount = parseMoney(principal);
        const fee = parseMoney(charges);
        if (!Number.isSafeInteger(amount + fee) || amount + fee <= 0) throw Error('Enter a valid principal and charges amount.');
        if (loan) {
          if (amount > Number(loan.remaining_paise)) throw Error('Principal exceeds the remaining loan balance.');
          result = await supabase.from('loan_installments').upsert({ id, loan_id: loan.id, due_on: date,
            principal_paise: amount, charges_paise: fee }, { ignoreDuplicates: true });
        } else {
          if (!name.trim() || date > today()) throw Error('Enter a loan name and a start date on or before today.');
          result = await supabase.from('loans').upsert({ id, name: name.trim(), started_on: date,
            principal_paise: amount, deposit_account_id: account }, { ignoreDuplicates: true });
        }
      }
      if (result.error) throw result.error;
      onSaved();
    } catch (issue) {
      setError(issue.message || 'Could not save.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return <Dialog title={item ? 'Record EMI payment' : loan ? 'Schedule EMI' : 'Add loan'} onClose={() => { if (!saving.current) onClose(); }}>
    {loan ? <Text style={styles.label}>{loan.name}</Text> : <Field label="Loan name" value={name} onChangeText={setName} />}
    {item ? <Text style={styles.body}>{money(Number(item.principal_paise) + Number(item.charges_paise))} · Due {item.due_on}</Text>
      : <Field numeric label={loan ? 'Principal in this EMI (₹)' : 'Principal outstanding (₹)'} value={principal} onChangeText={setPrincipal} />}
    {loan && !item && <Field numeric label="Interest and fees in this EMI (₹)" value={charges} onChangeText={setCharges} />}
    <Field label={(item ? 'Payment date' : loan ? 'Due date' : 'Start of tracking') + ' (YYYY-MM-DD)'} value={date} onChangeText={setDate} />
    {(!loan || item) && <>
      <Text style={styles.label}>{item ? 'Paid from' : 'Deposit loan proceeds'}</Text>
      <Chips choices={item ? accountChoices : [{ id: 'none', label: 'Already accounted for' }, ...accountChoices]}
        selected={[account ?? 'none']} onSelect={value => setAccount(value === 'none' ? null : value)} />
      {!loan && <Text style={styles.small}>Choose a bank only for a new disbursement that is missing from its balance.</Text>}
    </>}
    {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
    <Button title={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={save} />
  </Dialog>;
}

function CardReminderForm({ bill, userId, onClose }) {
  const [days, setDays] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    selectedDays(userId, bill.id).then(values => { if (active) setDays(values); })
      .catch(issue => { if (active) setError(issue.message); });
    return () => { active = false; };
  }, [userId, bill.id]);
  async function save() {
    setBusy(true);
    try {
      await saveDays(userId, bill, days);
      onClose();
    } catch (issue) {
      setError(issue.message || 'Could not schedule reminders.');
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title="Payment reminders" onClose={() => { if (!busy) onClose(); }}>
    <Text style={styles.body}>Due {bill.due_on} · Notify on this device at 9 AM local time.</Text>
    <Text style={styles.small}>Select any reminder days. Clear all to turn reminders off.</Text>
    {days && <Chips choices={[{ id: 3, label: '3 days before' }, { id: 1, label: '1 day before' }, { id: 0, label: 'Due day' }]}
      selected={days} onSelect={id => setDays(previous => previous.includes(id) ? previous.filter(d => d !== id) : [...previous, id])} />}
    {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
    <Button title="Save reminders" onPress={save} disabled={!days || busy} />
  </Dialog>;
}

function MoneyForm({ action, bill, accounts, userId, onSaved, onClose }) {
  const sources = accounts.filter(a => a.kind !== 'card');
  const cards = accounts.filter(a => a.kind === 'card');
  const [source, setSource] = useState(sources[0]?.id);
  const [destination, setDestination] = useState(bill?.card_id ?? (action === 'Statement' ? cards[0]?.id : null));
  const [kind, setKind] = useState('bank');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState(bill ? (Number(bill.remaining_paise) / 100).toFixed(2) : action === 'Account' ? '0' : '');
  const [date, setDate] = useState(today);
  const [due, setDue] = useState(today);
  const [details, setDetails] = useState(false);
  const [tags, setTags] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [id] = useState(moneyId);
  const writing = useRef(false);
  const choices = items => items.map(a => ({ id: a.id, label: a.name }));
  const transfer = action === 'Transfer' || action === 'Payment';
  async function save() {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const signed = action === 'Account' && amount.trim().startsWith('-');
      const units = parseMoney(signed ? amount.trim().slice(1) : amount) * (signed ? -1 : 1);
      if (!Number.isSafeInteger(units) || (action !== 'Account' && units <= 0)) throw Error('Enter a valid amount in rupees.');
      if ((action === 'Account' || action === 'Purchase') && !name.trim()) throw Error('Enter a name or description.');
      if (action !== 'Account') {
        for (const value of action === 'Statement' ? [date, due] : [date]) {
          const parsed = new Date(value + 'T00:00:00Z');
          if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw Error('Enter a date as YYYY-MM-DD.');
        }
      }
      let result;
      if (action === 'Account') {
        result = await supabase.from('money_accounts').upsert({ id, name: name.trim(), kind, opening_paise: units },
          { ignoreDuplicates: true });
      } else if (action === 'Purchase') {
        await savePersonalExpense(await clientForAccount(userId), userId, { id, description: name.trim(), amount: units, spentOn: date, accountId: destination, ...tags, category: categoryKey(tags.category) });
        void rememberCategory(userId, tags.category);
      } else if (action === 'Statement') {
        result = await supabase.from('card_statements').upsert({
          id, card_id: destination, issued_on: date, due_on: due, billed_paise: units,
        }, { ignoreDuplicates: true });
      } else {
        if (!source || !destination || source === destination) throw Error('Choose two different accounts.');
        result = await supabase.rpc('record_money_transfer', {
          p_id: id, p_from: source, p_to: destination, p_amount: units, p_date: date, p_statement: bill?.id ?? null,
        });
      }
      if (result?.error) throw result.error;
      if (action === 'Payment' && supportsReminders) {
        // The transfer already committed. Reconcile against the server's remaining balance.
        try { await reconcileReminders(supabase, userId); }
        catch { /* Foreground sync retries notification cleanup. */ }
      }
      onSaved();
    } catch (issue) {
      setError(issue.message || 'Could not save. Try again.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return <Dialog title={action} onClose={() => { if (!writing.current) onClose(); }}>
    {action === 'Account' && <Chips choices={['cash','bank','card'].map(id => ({ id, label: id }))} selected={[kind]} onSelect={setKind} />}
    {(action === 'Account' || action === 'Purchase') && <Field label={action === 'Account' ? 'Account name' : 'Description'} value={name} onChangeText={setName} />}
    <Field label={action === 'Account' ? (kind === 'card' ? 'Opening amount owed (₹)' : 'Opening balance (₹)') : 'Amount (₹)'} numeric value={amount} onChangeText={setAmount} />
    {action !== 'Account' && <Field label={action === 'Statement' ? 'Statement date (YYYY-MM-DD)' : 'Date (YYYY-MM-DD)'} value={date} onChangeText={setDate} />}
    {action === 'Statement' && <Field label="Due date (YYYY-MM-DD)" value={due} onChangeText={setDue} />}
    {transfer && <><Text style={styles.label}>Pay from</Text>
      <Chips choices={choices(sources)} selected={[source]} onSelect={setSource} /></>}
    {action === 'Transfer' && cards.some(a => a.id === destination) && <Text style={styles.small}>This reduces the card balance. To pay a specific bill, use Record payment on that statement.</Text>}
    {action === 'Payment' && <Text style={styles.body}>To {cards.find(a => a.id === destination)?.name} · Due {bill.due_on}</Text>}
    {action !== 'Account' && action !== 'Payment' && <>
      <Text style={styles.label}>{action === 'Purchase' ? 'Paid with' : action === 'Statement' ? 'Card' : 'To account'}</Text>
      <Chips choices={action === 'Purchase' ? [{ id: 'none', label: 'Untracked' }, ...choices(accounts)]
        : choices(action === 'Statement' ? cards : accounts.filter(a => a.id !== source))}
        selected={[destination ?? 'none']} onSelect={id => setDestination(id === 'none' ? null : id)} />
    </>}
    {action === 'Purchase' && <>
      <CategoryField userId={userId} value={tags.category} onChange={category => setTags({ ...tags, category })} />
      <Button title={details ? 'Hide details' : 'Add details'} secondary onPress={() => setDetails(!details)} />
      {details && Object.entries({ paymentMedium: 'Payment medium', mood: 'Mood after purchase' }).map(([key, label]) =>
        <Field key={key} label={label + ' (optional)'} value={tags[key] ?? ''} maxLength={40}
          onChangeText={value => setTags(previous => ({ ...previous, [key]: value.toLowerCase().trimStart().replace(/ +/g, '_') || null }))} />)}
    </>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={save} />
  </Dialog>;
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

function SpendingActions({ row, userId, onClose, onEdit, onOpenGroup, onNote, onDelete }) {
  const operation = useSave();
  const { busy, error, run } = operation;
  return <Dialog title="Expense options" onClose={() => { if (!busy) onClose(); }}>
    <View style={styles.card}>
      <Text style={styles.label}>{row.description}</Text>
      <Text style={styles.body}>{row.day} · {categoryLabel(row.category)}</Text>
      <Text style={styles.label}>{row.shared ? 'Your share · ' : ''}{money(row.amount)}</Text>
      {row.shared && <Text style={styles.small}>Editing or deleting affects the whole split.</Text>}
    </View>
    {row.shared && <Button secondary disabled={busy} title={'Open ' + row.group.name} onPress={onOpenGroup} />}
    {row.shared && userId && <Button secondary disabled={busy} title="My category and details" onPress={onNote} />}
    <Button disabled={busy} title="Edit expense" onPress={() => run(async () => {
      const edit = row.shared && userId ? await splitForEdit(supabase, row.group, row.original)
        : { group: row.group, entry: row.original };
      onEdit(edit);
    })} />
    <DeleteExpense entry={row.original} shared={row.shared} operation={operation} onDelete={onDelete} />
    {!!error && <Text style={styles.error}>{error}</Text>}
  </Dialog>;
}

function MenuItem({ title, onPress }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={styles.listRow}>
    <Text style={styles.body}>{title}</Text>
  </Pressable>;
}

const settingsKey = 'split-dog-display-settings';
const lastTabKey = 'split-dog-last-tab';

function Ledger({ session, incomingInvite, clearInvite }) {
  const [guestUpi,setGuestUpi]=useState('');
  const [upiDraft,setUpiDraft]=useState('');
  const [profileError,setProfileError]=useState('');
  const [cloudVersion,setCloudVersion]=useState(0);
  const refreshCloud = useCallback(() => setCloudVersion(version => version + 1), []);
  useEffect(()=>{if(session)return;let live=true;AsyncStorage.getItem('split-dog-device-upi').then(v=>{if(live)setGuestUpi(v??'');}).catch(()=>{});return()=>{live=false;};},[]);
  const [groups, setGroups] = useState(null);
  const [active, setActive] = useState(null);
  const [tab, setCurrentTab] = useState(null);
  const [settings, setSettings] = useState({});
  const visible = visibleTabs(settings.hidden);
  useEffect(() => {
    let live = true;
    AsyncStorage.multiGet([lastTabKey, settingsKey]).then(([[, saved], [, raw]]) => {
      if (!live) return;
      const prefs = JSON.parse(raw || '{}');
      const allowed = visibleTabs(prefs.hidden);
      setSettings(prefs);
      setCurrentTab(allowed.includes(saved) ? saved : allowed[0]);
    }).catch(() => { if (live) setCurrentTab(tabs[0]); });
    return () => { live = false; };
  }, []);
  function setTab(next) {
    const target = visible.includes(next) ? next : visible[0];
    setCurrentTab(target);
    AsyncStorage.setItem(lastTabKey, target).catch(() => {});
  }
  function updateSettings(changes) {
    const next = { ...settings, ...changes };
    const allowed = visibleTabs(next.hidden);
    if (!allowed.includes(tab)) selectTab(allowed[0]);
    setSettings(next);
    AsyncStorage.setItem(settingsKey, JSON.stringify(next)).catch(() => {});
  }
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const writing = useRef(false);
  useEffect(() => {
    void load();
    if (Platform.OS !== 'web') return;
    function onStorage(event) {
      if (event.key === null || event.key === 'split-dog-ledger-v1') void load();
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  async function load() {
    setLoading(true);
    setError('');
    try {
      setGroups(await guestItems());
    } catch {
      setError('Could not load your groups from this device.');
    } finally {
      setLoading(false);
    }
  }
  async function addLocal(item, openGroup = false) {
    const next = await addGuestItem(item);
    setGroups(next);
    if (item.members) {
      setTab('Split');
      setActive(openGroup ? item.id : null);
    } else if (item.kind === 'personal') {
      setTab('Personal');
    }
    setDialog(null);
  }
  useEffect(() => {
    if (!incomingInvite) return;
    setDialog({ type: 'join', code: incomingInvite });
    clearInvite();
  }, [incomingInvite]);
  if (loading || tab === null) return <ActivityIndicator style={styles.safe} />;
  if (!groups) return <SafeAreaView style={styles.safe}><View style={styles.content}>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text><Button title="Try again" onPress={load} />
  </View></SafeAreaView>;
  const available = groups.filter(item => !item.claimedBy || item.claimedBy === session?.user.id);
  const deviceGroups = available.filter(item => item.members && !item.claimedBy);
  const group = !session && deviceGroups.find(item => item.id === active);
  const deviceBalances = !session && tab === 'Split' && !group
    ? deviceGroups.map(item => ({ ...item, balance: balancesFor(item)[item.self ?? item.members[0].id] ?? 0 }))
    : [];
  const userId = session?.user.id;
  const closeDialog = () => setDialog(null);
  const openDialog = type => setDialog({ type });
  const showPersonal = !['money', 'finance', 'profile', 'income', 'personalHistory'].includes(dialog?.type);

  function selectTab(next) {
    setActive(null);
    setTab(next);
  }

  async function saveQuickLocal(item, groupId) {
    if (!groupId) return addLocal(item);
    setGroups(await writeGuestEntry(groupId, item));
    setActive(groupId === group?.id ? groupId : null);
    setTab('Split');
    closeDialog();
  }
  const balances = group ? balancesFor(group) : {};
  const payments = suggestPayments(balances);
  const member = id => group.members.find(person => person.id === id).name;
  function saveEntry(entry) {
    if (writing.current) return;
    writing.current = true;
    writeGuestEntry((dialog.group ?? group).id, entry, dialog.entry).then(next => {
      setGroups(next); setDialog(null); setError('');
    }).catch(issue => setError(issue.message)).finally(() => { writing.current = false; });
  }
  return <SafeAreaView style={styles.safe}>
    <View style={styles.appBar}>
      <View style={[styles.shellWidth, styles.row]}>
        <Text style={styles.brand}>Split Dog</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Open menu" onPress={() => openDialog('menu')} style={styles.menuIcon}>
          <View style={styles.menuLine} /><View style={styles.menuLine} /><View style={styles.menuLine} />
        </Pressable>
      </View>
    </View>
    <ScrollView key={group?.id || tab} style={styles.flex} contentContainerStyle={styles.content}>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {group ? <>
        <View style={styles.hero}>
          <Button secondary title={tab === 'Personal' ? 'Back to Personal' : 'Back to splits'} onPress={() => setActive(null)} />
          <Text style={styles.heading}>{group.name}</Text>
          <Text style={styles.body}>{group.members.length} members · INR</Text>
          <Button title="+ Add expense" onPress={() => setDialog({ type: 'quick', group })} />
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
          {entry.kind === 'expense' && <Button title="Edit or delete" secondary onPress={() => setDialog({ type: "expense", entry })} />}
        </View>) : <Text style={styles.body}>Your expenses and repayments will appear here.</Text>}</View>
      </> : tab === 'Personal' ? <>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={styles.heading}>Personal</Text>
          <Button secondary title="Analytics" onPress={() => openDialog('analytics')} />
        </View>
        {showPersonal && <PersonalOverview chart={settings.chart} analytics={dialog?.type === 'analytics'} onClose={() => setDialog(null)}
          userId={userId} items={available}
          revision={cloudVersion} onAdd={() => setDialog({ type: 'quick', mode: 'Personal' })}
          onSpend={row => setDialog({ type: 'spend', row })} onHistory={() => openDialog('personalHistory')} />}
      </> : <>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={styles.heading}>Split</Text>
          <Button secondary title="History" onPress={() => openDialog('splitHistory')} />
        </View>
        {session ? <CloudLedgers userId={userId} revision={cloudVersion}
          onAdd={() => setDialog({ type: 'quick', mode: 'Split' })} /> : <>
          <SplitSummary balances={deviceBalances.map(item => item.balance)} />
          <Button title="+ Add split" onPress={() => setDialog({ type: 'quick', mode: 'Split' })} />
          <Text style={styles.section}>Groups &amp; one-offs</Text>
          {deviceBalances.length ? deviceBalances.map(item => <SplitRow key={item.id}
            name={item.name} detail={item.kind === 'one_off' ? 'One-off split' : item.members.length + ' members'}
            balance={item.balance} onPress={() => setActive(item.id)} />)
            : <Text style={styles.small}>Your groups and one-off splits will appear here.</Text>}
        </>}
      </>}
      {userId && <PendingSync userId={userId} onSynced={refreshCloud} />}
    </ScrollView>
    {visible.length > 1 && <View style={styles.tabBar}>
      <View style={[styles.shellWidth, styles.row]}>
        {visible.map(label => <Pressable key={label} accessibilityRole="tab"
          accessibilityState={{ selected: tab === label }} onPress={() => selectTab(label)}
          style={[styles.tab, tab === label && styles.tabSelected]}>
          <Text style={[styles.tabLabel, tab === label && styles.tabLabelSelected]}>{label}</Text>
        </Pressable>)}
      </View>
    </View>}
    {dialog?.type === 'settings' && <Dialog title="Settings" onClose={closeDialog}>
      <Text style={styles.section}>Analytics chart</Text>
      <Chips choices={['Bar', 'Pie'].map(id => ({ id, label: id + ' chart' }))}
        selected={[settings.chart ?? 'Bar']} onSelect={chart => updateSettings({ chart })} />
      <Text style={styles.section}>Bottom tabs</Text>
      <Text style={styles.small}>Choose which tabs appear on this device. Keep at least one selected.</Text>
      <Chips choices={tabs.map(id => ({ id, label: id }))} selected={visible} onSelect={id => {
        if (visible.length === 1 && visible.includes(id)) return;
        updateSettings({ hidden: tabs.filter(tab => tab === id ? visible.includes(tab) : !visible.includes(tab)) });
      }} />
    </Dialog>}
    {dialog?.type === 'menu' && <Modal transparent animationType="fade" onRequestClose={closeDialog}>
      <View style={styles.menuBackdrop}>
        <Pressable accessibilityLabel="Close menu" accessibilityRole="button" onPress={closeDialog} style={styles.flex} />
        <SafeAreaView accessibilityViewIsModal style={styles.menuDrawer}>
          <ScrollView contentContainerStyle={styles.menuContent}>
            <View style={styles.row}><Text accessibilityRole="header" style={styles.heading}>Menu</Text>
              <CloseButton onPress={closeDialog} /></View>
            {session && <>
              <MenuItem title="Add income" onPress={() => openDialog('income')} />
              <MenuItem title="Monthly recap & budget" onPress={() => openDialog('finance')} />
              <MenuItem title="Accounts, cards & loans" onPress={() => openDialog('money')} />
            </>}
            <MenuItem title="Settings" onPress={() => openDialog('settings')} />
            <MenuItem title="New group" onPress={() => openDialog('group')} />
            <MenuItem title="Join by link or code" onPress={() => openDialog('join')} />
            <MenuItem title="Payment profile" onPress={() => {
              if (session) openDialog('profile');
              else {
                setUpiDraft(guestUpi);
                setProfileError('');
                openDialog('guestProfile');
              }
            }} />
            {supabase && <MenuItem title="Account & sync" onPress={() => openDialog('account')} />}
            {session && available.length > 0 && <MenuItem title="Review device data" onPress={() => openDialog('imports')} />}
            {!session && available.some(item => item.kind === 'invitation') &&
              <MenuItem title="Saved invitations" onPress={() => openDialog('savedInvites')} />}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>}
    {dialog?.type === 'account' && <Account session={session} onClose={closeDialog} />}
    {dialog?.type === 'money' && session && <MoneyScreen userId={userId} onClose={closeDialog} />}
    {['finance', 'profile', 'income'].includes(dialog?.type) && session && <FinanceTools userId={userId}
      initialTab={dialog.type === 'profile' ? 'UPI' : 'Budget'} addIncome={dialog.type === 'income'}
      onClose={closeDialog} />}
    {dialog?.type === 'quick' && <QuickAdd userId={userId} initialMode={dialog.mode} group={dialog.group}
      deviceGroups={deviceGroups} onClose={closeDialog} onSaved={mode => { setTab(mode); refreshCloud(); }} onLocal={saveQuickLocal} />}
    {dialog?.type === 'splitHistory' && <SplitHistory userId={userId} groups={deviceGroups} onClose={closeDialog} />}
    {dialog?.type === 'spend' && <SpendingActions row={dialog.row} userId={userId} onClose={closeDialog}
      onEdit={edit => setDialog({ type: edit.group && !userId ? 'expense' : 'editPersonal', ...edit })}
      onNote={() => setDialog({ type: 'spendNote', row: dialog.row })}
      onOpenGroup={() => {
        if (userId) setDialog({ type: 'spendGroup', group: dialog.row.group });
        else { setActive(dialog.row.group.id); closeDialog(); }
      }}
      onDelete={async () => {
        const { original, group } = dialog.row;
        if (userId) {
          if (group) await deleteGroupExpense(supabase, group.id, original);
          else await deletePersonalExpense(supabase, userId, original);
          refreshCloud();
        } else {
          setGroups(await (group ? writeGuestEntry(group.id, null, original) : changeGuestPersonal(original, null)));
        }
        closeDialog();
      }} />}
    {dialog?.type === 'spendGroup' && <CloudDetail userId={userId} group={dialog.group}
      onClose={() => { refreshCloud(); closeDialog(); }} />}
    {dialog?.type === 'spendNote' && <PrivateNote userId={userId} groupId={dialog.row.group.id}
      expense={dialog.row.original} onClose={() => { refreshCloud(); closeDialog(); }} />}
    {dialog?.type === 'editPersonal' && <QuickAdd group={dialog.group} userId={userId} original={dialog.entry}
      onPersonalChange={async (entry, changes) => setGroups(await changeGuestPersonal(entry, changes))}
      onClose={() => { refreshCloud(); closeDialog(); }} />}
    {dialog?.type === 'personalHistory' && session && <PersonalHistory userId={session.user.id} onClose={()=>setDialog(null)} />}
    {dialog?.type === 'imports' && session && <GuestImports items={available} user={session.user}
      onSaved={next=>{setGroups(next);setCloudVersion(n=>n+1);}} onClose={()=>setDialog(null)} />}
    {dialog?.type === 'savedInvites' && <Dialog title="Saved invitations" onClose={closeDialog}>
      <Text style={styles.body}>Sign in, then open Review device data to accept your saved invitations.</Text>
      <Button title="Sign in" onPress={() => openDialog('signIn')} />
    </Dialog>}
    {dialog?.type === 'join' && <JoinGroup user={session?.user} initialCode={dialog.code} onClose={()=>setDialog(null)}
      onSaved={async()=>{setGroups(await guestItems());refreshCloud();setTab('Split');setDialog(session ? null : {type:'signIn'});}} />}
    {dialog?.type === 'signIn' && <SignInForm onClose={() => setDialog(null)} />}
    {dialog?.type === 'guestProfile' && <Dialog title="Device payment profile" onClose={()=>setDialog(null)}>
      <Field label="Your UPI ID (optional)" value={upiDraft} onChangeText={setUpiDraft} />
      <Text style={styles.small}>Stored on this device for copying when someone owes you on a quick split.</Text>
      {!!profileError && <Text style={styles.error}>{profileError}</Text>}
      <Button title="Save profile" onPress={async()=>{try{const v=upiDraft.trim();if(v&&!/^[^@\s]+@[^@\s]+$/.test(v))throw Error('Enter a UPI ID such as name@bank.');
        await AsyncStorage.setItem('split-dog-device-upi',v);setGuestUpi(v);setDialog(null);}catch(e){setProfileError(e.message);}}}/>
    </Dialog>}
    {dialog?.type === 'group' && <GroupForm onClose={() => setDialog(null)} onSave={async item => {
      if(!session){await addLocal(item, true);return;}
      const client=await clientForAccount(session.user.id);
      const {error}=await client.rpc('import_device_ledger',{p_ledger:item,p_self:item.members[0].id});
      if(error)throw error;
      refreshCloud();setTab('Split');setDialog(null);
    }} />}
    {dialog?.type === 'expense' && <ExpenseForm group={dialog.group ?? group} entry={dialog.entry} onClose={() => setDialog(null)} onSave={saveEntry}
      onDelete={async () => {
        setGroups(await writeGuestEntry((dialog.group ?? group).id, null, dialog.entry));
        closeDialog();
      }} />}
    {dialog?.type === 'payment' && <PaymentForm upi={guestUpi} group={group} payment={dialog.payment} onClose={() => setDialog(null)} onSave={saveEntry} />}
  </SafeAreaView>;
}

export default function App() {
  useEffect(() => {
    if (!supabase || !supportsReminders) return;
    let owner;
    let timer;
    let active = true;
    let work = Promise.resolve();
    function refresh() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        work = work.then(() => {
          if (active && owner !== undefined) return reconcileReminders(supabase, owner);
        }).catch(() => { /* Retry on next session or foreground event. */ });
      }, 0);
    }
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      owner = session?.user.id ?? null;
      refresh();
    });
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { active = false; clearTimeout(timer); data.subscription.unsubscribe(); foreground.remove(); };
  }, []);
  const [session, setSession] = useState(supabase ? undefined : null);
  useEffect(() => watchSession(setSession), []);
  const [invitation, setInvitation] = useState(null);
  useEffect(() => {
    let live = true;
    function receive(url) {
      const token = url && inviteCode(url);
      if (!live || !token) return;
      setInvitation(token);
      if (Platform.OS === 'web') {
        const clean = new URL(window.location.href);
        clean.searchParams.delete('invite');
        window.history.replaceState(window.history.state, '', clean);
      }
    }
    const listener = Linking.addEventListener('url', event => receive(event.url));
    if (Platform.OS === 'web') receive(window.location.href);
    else Linking.getInitialURL().then(receive).catch(()=>{});
    return () => { live = false; listener.remove(); };
  }, []);
  const [callbackError, setCallbackError] = useState('');
  useEffect(() => {
    resumeGoogleSignIn().catch(issue => setCallbackError(issue.message || 'Google sign-in failed. Try again.'));
  }, []);
  return <SafeAreaProvider>
    {!!callbackError && !session && <Text accessibilityRole="alert" style={styles.error}>{callbackError}</Text>}
    {session === undefined ? <ActivityIndicator /> : <Ledger key={session?.user.id ?? 'device'} session={session}
      incomingInvite={invitation} clearInvite={()=>setInvitation(null)} />}
  </SafeAreaProvider>;
}
