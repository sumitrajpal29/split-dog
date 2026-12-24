import { Directory, useSplitDirectory } from './useSplitDirectory';
import { DirectoryDialog, PersonDetail, SplitLists } from './SplitPeople';
import { localOnly } from './splitDirectory';
import { DeviceOptions, accountLabel } from './PaymentOptions';
import { UserError, userMessage } from './errors.js';
import { ExpenseDays } from './ExpenseDays';
import { deviceSpending, groupActivity } from './spending';
import { RequireCategory } from './CategoryField';
import { categorySettingKey } from './spendEntry';
import { AllSpends, AppHeader, BudgetForm, CustomizeHome, Dashboard, FloatingAdd, NavRow, Toggle } from './Home';
import { Feedback, feedbackFor } from './haptics';
import { homePreferences } from './homePreferences';
import { UnifiedHistory } from './UnifiedHistory';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, Clipboard, AppState, ActivityIndicator, BackHandler, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { balancesFor, parseMoney, suggestPayments } from './ledger.js';
import { getSupabaseStatus } from './supabaseStatus.js';
import { supabase, watchSession } from './supabaseClient';
import { resumeGoogleSignIn, signInWithGoogle } from './googleAuth';
import { deleteGroupExpense, deletePersonalExpense, readMonthlyRecap, watchLedger } from './ledgerStore.js';

import { reconcileReminders, saveDays, selectedDays, supportsReminders } from './cardReminders';

import { Icon, IconButton, money, moneyId, today, Button, Chips, Dialog, Field, styles } from './ui';
import { FinanceTools } from './FinanceTools';
import { convertGuestExpense, changeGuestPersonal, addGuestItem, guestItems, writeGuestEntry } from './guestStore';
import { GuestImports, JoinGroup } from './GuestTransfers';
import { inviteCode } from './invitations';
import { Analytics } from './PersonalHistory';
import { useSave, CreatedNotice, CloudDetail, SpendingActions, SplitHistory, QuickAdd, PendingSync, SplitSummary } from './SplitFlows';


function PaymentForm({ group, payment, onSave, onClose, upi }) {
  const { accounts } = React.useContext(Directory);
  const [accountId, setAccountId] = useState(null);
  const [amount, setAmount] = useState((payment.amount / 100).toFixed(2));
  const { busy, error, run } = useSave();
  const member = id => group.members.find(person => person.id === id).name;
  async function save() {
    const units = parseMoney(amount);
    if (!Number.isSafeInteger(units) || units <= 0 || units > payment.amount) {
      throw new UserError('Enter an amount up to ' + money(payment.amount) + '.');
    }
    await onSave({ ...payment, accountId, amount: units, id: moneyId(), kind: 'payment', createdAt: Date.now() });
  }
  return <Dialog title="Record repayment" onClose={() => { if (!busy) onClose(); }}>
    <Text style={styles.body}>{member(payment.from)} paid {member(payment.to)}</Text>
    <Field label="Amount (₹)" value={amount} onChangeText={setAmount} numeric />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!!accounts.length && [payment.from, payment.to].includes(group.self) && <>
      <Text style={styles.label}>{payment.to === group.self ? 'Received into' : 'Paid from'}</Text>
      <Chips choices={[{ id: null, label: 'Untracked' }, ...accounts.map(a => ({ id: a.id, label: accountLabel(a) }))]}
        selected={[accountId]} onSelect={setAccountId} />
    </>}
    {upi && group.self===payment.to && <><Text selectable style={styles.body}>{upi}</Text><IconButton icon="content-copy" label="Copy payment details"
      onPress={()=>Clipboard.setString(member(payment.to)+' · '+upi+' · ₹'+amount)} /></>}
    <Button title="Record repayment" disabled={busy} onPress={() => run(save, 'payment')} />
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
      if (!supabase) throw new UserError('Sign-in is unavailable right now. Try again later.');
      await signInWithGoogle();
    } catch (issue) {
      setError(userMessage(issue, 'signIn'));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <Dialog title="Sign in" onClose={() => { if (!inFlight.current) onClose(); }}>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Text style={styles.body}>Your guest expenses stay on this device. After signing in, choose which records to bring into your account.</Text>
    {supabase ? <Button title="Continue with Google" onPress={submit} disabled={pending} />
      : <Text style={styles.small}>Sign-in is unavailable in this build. You can keep using Split Dog on this device.</Text>}
    <Button secondary title="Continue as guest" onPress={onClose} disabled={pending} />
  </Dialog>;
}

function Account({ session, onClose }) {
  const [connection,setConnection]=useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError('');
    try {
      const { error: issue } = await supabase.auth.signOut({ scope: 'local' });
      if (issue) throw issue;
    } catch (issue) {
      setError(userMessage(issue, 'signOut'));
    } finally {
      setSigningOut(false);
    }
  }

  return <Dialog title="Account & sync" onClose={onClose}>
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.label}>Account</Text>
        <Text style={styles.small}>{session.user.email || session.user.phone || 'Signed in'}</Text>
      </View>
      <Button title="Sign out" secondary onPress={signOut} disabled={signingOut} />
    </View>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Connection status" secondary onPress={()=>setConnection(!connection)} />
    {connection && <DatabaseStatus />}
  </Dialog>;
}

function MoneyScreen({ userId, onClose, transfer = false, optionsOnly = false }) {
  const [created, setCreated] = useState(null);
  const transferRequested = useRef(transfer);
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
          optionsOnly ? { data: [] } : supabase.from('card_statement_balances').select('id,card_id,issued_on,due_on,remaining_paise,billed_paise')
            .eq('owner_id', userId).order('issued_on', { ascending: false }).order('id').limit(limit + 1),
          optionsOnly ? { spending_paise: 0 } : readMonthlyRecap(supabase, today()),
        ]);
        if (balances.error || bills.error) throw balances.error ?? bills.error;
        if (current && request === generation) {
          setAccounts(balances.data);
          if (transferRequested.current) {
            transferRequested.current = false;
            if (balances.data.length > 1 && balances.data.some(a => a.kind !== 'card')) setForm({ action: 'Transfer' });
          }
          setStatements(bills.data);
          if (!optionsOnly && supportsReminders) void reconcileReminders(supabase, userId).catch(() => {});
          setMonthlySpending(recap.spending_paise);
          setReady(true);
          setError('');
        }
      } catch (issue) {
        if (current && request === generation) setError(userMessage(issue, 'accounts'));
      }
    }
    void refresh();
    const stop = watchLedger(supabase, { userId }, refresh);
    return () => { current = false; stop(); };
  }, [userId, revision, limit, viewingLoans, optionsOnly]);

  if (form?.action === 'Finance') return <FinanceTools userId={userId} accounts={accounts} onClose={() => { setForm(null); setRevision(n => n + 1); }} />;
  if (form?.action === 'Reminders') return <CardReminderForm bill={form.bill} userId={userId} onClose={() => setForm(null)} />;
  if (form?.action === 'Loans') return <LoanScreen accounts={accounts} userId={userId}
    onClose={() => { setForm(null); setRevision(n => n + 1); }} />;
  if (form?.action === 'Purchase') return <QuickAdd personalOnly userId={userId} onCreated={setCreated}
    onClose={() => setForm(null)} onSaved={() => setRevision(n => n + 1)} />;
  if (form) return <MoneyForm key={form.action + (form.bill?.id ?? '')} {...form} accounts={accounts} userId={userId}
    onClose={() => setForm(null)} onSaved={() => { setForm(null); setRevision(n => n + 1); }} />;
  return <Dialog title={optionsOnly ? "Payment options" : "Accounts, cards & loans"} onClose={onClose}>
    {created && <CreatedNotice created={created} onDismiss={() => setCreated(null)} onUndone={() => setRevision(n => n + 1)} />}
    {transfer && ready && (accounts.length < 2 || !accounts.some(a => a.kind !== 'card')) &&
      <Text style={styles.small}>To transfer, add at least two accounts including a bank or cash account.</Text>}
    {!!error && <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="Retry" onPress={() => setRevision(n => n + 1)} /></>}
    {!ready && !error && <ActivityIndicator />}
    {ready && <>
      {optionsOnly ? <Text style={styles.small}>Only you can see these accounts. A split you pay for uses the full bill amount.</Text> : <>
      <Text style={styles.section}>Spent this month</Text>
      <Text style={styles.heading}>{money(Number(monthlySpending))}</Text>
      <Text style={styles.small}>Personal expenses, your shares of synced splits, and paid loan charges</Text>
      <Text style={styles.section}>Your accounts</Text></>}
      {accounts.map(account => <View key={account.id} style={styles.row}>
        <Text style={[styles.body, styles.flex]}>{account.name} · {account.kind}</Text>
        <Text style={styles.label}>{money(Number(account.balance_paise))}{account.kind === 'card' ? ' owed' : optionsOnly ? ' left' : ''}</Text>
      </View>)}
      {optionsOnly ? <Button title="Add payment option" onPress={() => setForm({ action: 'Account' })} /> : <>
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
      {statements.length > limit && <Button title="Older statements" secondary onPress={() => setLimit(n => n + 20)} />}</>}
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
        if (current && request === version) setError(userMessage(issue, 'loans'));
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
      if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) throw new UserError('Enter a date as YYYY-MM-DD.');
      let result;
      if (item) {
        result = await supabase.rpc('pay_installment', { p_id: item.id, p_account: account, p_paid_on: date });
      } else {
        const amount = parseMoney(principal);
        const fee = parseMoney(charges);
        if (!Number.isSafeInteger(amount + fee) || amount + fee <= 0) throw new UserError('Enter a valid principal and charges amount.');
        if (loan) {
          if (amount > Number(loan.remaining_paise)) throw new UserError('Principal exceeds the remaining loan balance.');
          result = await supabase.from('loan_installments').upsert({ id, loan_id: loan.id, due_on: date,
            principal_paise: amount, charges_paise: fee }, { ignoreDuplicates: true });
        } else {
          if (!name.trim() || date > today()) throw new UserError('Enter a loan name and a start date on or before today.');
          result = await supabase.from('loans').upsert({ id, name: name.trim(), started_on: date,
            principal_paise: amount, deposit_account_id: account }, { ignoreDuplicates: true });
        }
      }
      if (result.error) throw result.error;
      onSaved();
    } catch (issue) {
      setError(userMessage(issue, 'loan'));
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
      .catch(issue => { if (active) setError(userMessage(issue, 'reminders')); });
    return () => { active = false; };
  }, [userId, bill.id]);
  async function save() {
    setBusy(true);
    try {
      await saveDays(userId, bill, days);
      onClose();
    } catch (issue) {
      setError(userMessage(issue, 'reminders'));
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
      if (!Number.isSafeInteger(units) || (action !== 'Account' && units <= 0)) throw new UserError('Enter a valid amount in rupees.');
      if (action === 'Account' && !name.trim()) throw new UserError('Enter an account name.');
      if (action !== 'Account') {
        for (const value of action === 'Statement' ? [date, due] : [date]) {
          const parsed = new Date(value + 'T00:00:00Z');
          if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new UserError('Enter a date as YYYY-MM-DD.');
        }
      }
      let result;
      if (action === 'Account') {
        result = await supabase.from('money_accounts').upsert({ id, name: name.trim(), kind, opening_paise: units },
          { ignoreDuplicates: true });
      } else if (action === 'Statement') {
        result = await supabase.from('card_statements').upsert({
          id, card_id: destination, issued_on: date, due_on: due, billed_paise: units,
        }, { ignoreDuplicates: true });
      } else {
        if (!source || !destination || source === destination) throw new UserError('Choose two different accounts.');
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
      setError(userMessage(issue, 'save'));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return <Dialog title={action} onClose={() => { if (!writing.current) onClose(); }}>
    {action === 'Account' && <Chips choices={['cash','bank','card'].map(id => ({ id, label: id }))} selected={[kind]} onSelect={setKind} />}
    {action === 'Account' && <Field label="Account name" value={name} onChangeText={setName} />}
    <Field label={action === 'Account' ? (kind === 'card' ? 'Opening amount owed (₹)' : 'Opening balance (₹)') : 'Amount (₹)'} numeric value={amount} onChangeText={setAmount} />
    {action !== 'Account' && <Field label={action === 'Statement' ? 'Statement date (YYYY-MM-DD)' : 'Date (YYYY-MM-DD)'} value={date} onChangeText={setDate} />}
    {action === 'Statement' && <Field label="Due date (YYYY-MM-DD)" value={due} onChangeText={setDue} />}
    {transfer && <><Text style={styles.label}>Pay from</Text>
      <Chips choices={choices(sources)} selected={[source]} onSelect={setSource} /></>}
    {action === 'Transfer' && cards.some(a => a.id === destination) && <Text style={styles.small}>This reduces the card balance. To pay a specific bill, use Record payment on that statement.</Text>}
    {action === 'Payment' && <Text style={styles.body}>To {cards.find(a => a.id === destination)?.name} · Due {bill.due_on}</Text>}
    {action !== 'Account' && action !== 'Payment' && <>
      <Text style={styles.label}>{action === 'Statement' ? 'Card' : 'To account'}</Text>
      <Chips choices={choices(action === 'Statement' ? cards : accounts.filter(a => a.id !== source))}
        selected={[destination]} onSelect={setDestination} />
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
    setStatus('Checking connection…');
    const timeout = setTimeout(() => controller.abort(), 10000);
    const result = await getSupabaseStatus(controller.signal);
    clearTimeout(timeout);
    if (request.current === controller) setStatus(result);
  }

  return <View style={styles.card}>
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.label}>Cloud sync</Text>
        <Text accessibilityLiveRegion="polite" style={styles.small}>{status ?? 'Check whether Split Dog can connect.'}</Text>
      </View>
      <Button title="Check connection" secondary onPress={check} />
    </View>
  </View>;
}

const settingsKey = 'split-dog-display-settings';

function Ledger({ session, incomingInvite, clearInvite }) {
  const [guestUpi,setGuestUpi]=useState('');
  const [upiDraft,setUpiDraft]=useState('');
  const [profileError,setProfileError]=useState('');
  const [cloudVersion,setCloudVersion]=useState(0);
  const refreshCloud = useCallback(() => setCloudVersion(version => version + 1), []);
  useEffect(()=>{if(session)return;let live=true;AsyncStorage.getItem('split-dog-device-upi').then(v=>{if(live)setGuestUpi(v??'');}).catch(()=>{});return()=>{live=false;};},[]);
  const [groups, setGroups] = useState(null);
  const [active, setActive] = useState(null);
  const [personId, setPersonId] = useState(null);
  const userId = session?.user.id;
  const [tab, setTab] = useState('Home');
  const [now, setNow] = useState(today);
  const [month, selectMonth] = useState(null);
  const [created, setCreated] = useState(null);
  const dismissCreated = useCallback(() => setCreated(null), []);
  const [historyOpen, setHistoryOpen] = useState(null);
  const [settingsError, setSettingsError] = useState('');
  const [settings, setSettings] = useState(null);
  const [home, setHome] = useState(homePreferences);
  const [requireCategory, setRequireCategory] = useState(false);
  const categoryKey = categorySettingKey(userId);
  const homeKey = 'split-dog-home:' + (userId ?? 'guest');
  const available = useMemo(() => groups?.filter(item => (!item.claimedBy || item.claimedBy === userId) && (!userId || !localOnly(item))) ?? [], [groups, userId]);
  const deviceGroups = available.filter(item => item.members && !item.claimedBy);
  const group = !session && deviceGroups.find(item => item.id === active);
  useEffect(() => {
    const refreshDate = () => setNow(today());
    const timer = setInterval(refreshDate, 60000);
    const foreground = AppState.addEventListener('change', refreshDate);
    return () => { clearInterval(timer); foreground.remove(); };
  }, []);
  useEffect(() => {
    let live = true;
    AsyncStorage.multiGet([settingsKey, categoryKey, homeKey]).then(([[, raw], [, required], [, dashboard]]) => {
      if (!live) return;
      setRequireCategory(required === 'true');
      const prefs = JSON.parse(raw || '{}') || {};
      setSettings(prefs);
      setHome(homePreferences(dashboard ? JSON.parse(dashboard)
        : { hiddenSections: prefs.hidden?.includes('Split') ? ['splits'] : [] }));
    }).catch(issue => { if (live) { setSettings({}); setSettingsError(userMessage(issue, 'settings')); } });
    return () => { live = false; };
  }, [categoryKey, homeKey]);
  function persist(key, value) {
    setSettingsError('');
    AsyncStorage.setItem(key, JSON.stringify(value)).catch(issue => setSettingsError(userMessage(issue, 'settings')));
  }
  function updateSettings(changes) {
    const next = { ...settings, ...changes };
    setSettings(next);
    persist(settingsKey, next);
  }
  function updateHome(changes) {
    const next = homePreferences({ ...home, ...changes });
    setHome(next);
    persist(homeKey, next);
  }
  const [dialog, setDialog] = useState(null);
  const directory = useSplitDirectory({ userId, items: available, setItems: setGroups, now,
    active: tab === 'Split' || ['group','quick','editExpense','spendGroup'].includes(dialog?.type),
    revision: cloudVersion, refresh: refreshCloud });
  const person = directory.people.find(p => p.id === personId);
  function back() {
    if (group) setActive(null);
    else if (person) setPersonId(null);
    else setTab('Home');
  }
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
      setPersonId(null);
      setTab('Home');
    }
    setDialog(null);
  }
  useEffect(() => {
    if (!incomingInvite) return;
    setDialog({ type: 'join', code: incomingInvite });
    clearInvite();
  }, [incomingInvite]);
  useEffect(() => {
    if (tab === 'Home' && !group) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => handler.remove();
  }, [tab, group, person]);
  if (loading || settings === null) return <ActivityIndicator style={styles.safe} />;
  if (!groups) return <SafeAreaView style={styles.safe}><View style={styles.content}>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text><Button title="Try again" onPress={load} />
  </View></SafeAreaView>;
  const closeDialog = () => setDialog(null);
  const openDialog = (type, props) => {
    if (type === 'history' || type === 'spends') setHistoryOpen(type);
    setDialog({ type, ...props });
  };
  const openSpend = row => openDialog('spend', { row });
  const returnFromSpend = () => historyOpen ? openDialog(historyOpen) : closeDialog();
  const showSplits = () => { setPersonId(null); setTab('Split'); setActive(null); closeDialog(); };
  const onCreated = notice => { if (!notice.inGroupDialog) setCreated(notice); };
  const onUndone = items => { if (items) setGroups(items); else refreshCloud(); };
  const title = group ? group.name : tab === 'Home' ? 'Split Dog' : person?.name ?? 'Splits';
  const isHome = tab === 'Home' && !group;
  function openGroup(row) {
    setTab('Split');
    if (userId) openDialog('spendGroup', { group: row });
    else { setActive(row.id); closeDialog(); }
  }
  const add = () => openDialog('quick', { mode: isHome ? 'Personal' : 'Split',
    person: isHome || group ? undefined : person, group: group || undefined });
  function paymentProfile() {
    if (userId) return openDialog('profile');
    setUpiDraft(guestUpi);
    setProfileError('');
    openDialog('guestProfile');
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
  async function saveEntry(entry) {
    if (writing.current) return;
    writing.current = true;
    try {
      const next = await writeGuestEntry((dialog.group ?? group).id, entry, dialog.entry);
      setGroups(next);
      closeDialog();
      setError('');
    } finally { writing.current = false; }
  }
  const hapticsEnabled = settings.haptics !== false;
  const feedback = feedbackFor(hapticsEnabled);
  return <Feedback.Provider value={feedback}>
  <Directory.Provider value={directory}><RequireCategory.Provider value={requireCategory}>
  <SafeAreaView style={styles.safe}>
    <AppHeader title={title} session={session} onAccount={() => openDialog(userId ? 'account' : 'signIn')}
      onHistory={!isHome ? () => openDialog('history') : null}
      onBack={isHome ? null : back} />
    <ScrollView key={group?.id || person?.id || tab} style={styles.flex} contentContainerStyle={[styles.content,
      { maxWidth: 560, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 25, gap: 13 }]}>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!!settingsError && <Text accessibilityRole="alert" style={styles.error}>{settingsError}</Text>}
      {group ? <>
        <View style={styles.row}>
          <Text style={styles.small}>{group.members.length} people · {group.kind === 'one_off' ? 'Direct split' : 'INR'}</Text>
          {group.kind !== 'one_off' && <Button title="Rename group" secondary icon="pencil-outline" onPress={() => openDialog('rename')} />}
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
        {group.entries.length ? <ExpenseDays rows={groupActivity(group, group.entries, member)}
          onSpend={row => setDialog({ type: 'spend', row })} />
          : <Text style={styles.body}>Your expenses and repayments will appear here.</Text>}
      </> : isHome ?
        <Dashboard userId={userId} items={available} month={month ?? now.slice(0, 7)} now={now}
          selectMonth={value => selectMonth(value === now.slice(0, 7) ? null : value)} revision={cloudVersion}
          active={!['money','finance','profile','income','worth','transfer','spendGroup'].includes(dialog?.type)}
          settings={home} update={updateHome} open={openDialog} onSpend={openSpend} onSplits={showSplits}
          onRepeat={preset => openDialog('quick', { preset })} />
        : person ? <PersonDetail person={person} onGroup={openGroup} /> : <>
          <SplitSummary balances={directory.loading || directory.error ? undefined : directory.all.map(row => row.balance)} />
          <SplitLists onGroup={openGroup} onPerson={setPersonId} open={openDialog} />
          <NavRow title="Payment profile" icon="account-cash-outline" onPress={paymentProfile} />
          {!userId && available.some(item => item.kind === 'invitation') &&
            <NavRow title="Saved invitations" icon="email-outline" onPress={() => openDialog('savedInvites')} />}
        </>}
    </ScrollView>
    <View style={[styles.shellWidth, { maxWidth: 560, paddingHorizontal: 20, paddingBottom: 15, paddingTop: 6, gap: 6 }]}>
      {created && <CreatedNotice key={created.id} created={created} masked={isHome && home.privacy}
        onDismiss={dismissCreated} onUndone={onUndone} />}
      <View style={styles.row}>
        <View style={[styles.flex, { alignItems: 'flex-start' }]}>
          {userId ? <PendingSync userId={userId} onSynced={refreshCloud} /> :
            <View style={styles.withIcon}><Icon name="cellphone" size={16} color="#55635a" />
              <Text style={styles.small}>On this device</Text></View>}
        </View>
        {group?.kind !== 'one_off' && <FloatingAdd title={isHome || group ? 'Add expense' : 'Add split'} expanded={home.labelAdd || (!userId && !available.length)}
          onPress={add} onLongPress={() => { feedback('selection'); openDialog('actions'); }} />}
      </View>
    </View>
    {historyOpen === 'spends' && <AllSpends key={userId ? cloudVersion : 'guest'} userId={userId} items={available}
      visible={dialog?.type === 'spends'} onSpend={openSpend} privacy={home.privacy}
      onClose={() => { setHistoryOpen(null); closeDialog(); }} />}
    {historyOpen === 'history' && <UnifiedHistory userId={userId} items={userId ? [] : available} revision={cloudVersion}
      group={group || undefined} person={group ? undefined : person} onChanges={() => openDialog('splitHistory')} deviceAccounts={directory.accounts}
      visible={dialog?.type === 'history'} onSpend={openSpend}
      onClose={() => { setHistoryOpen(null); closeDialog(); }} />}
    {dialog?.type === 'analytics' && <Analytics userId={userId} chart={settings.chart} revision={cloudVersion}
      initialMonth={dialog.month} deviceRows={userId ? [] : deviceSpending(available)} onSpend={openSpend} onClose={closeDialog} />}
    {dialog?.type === 'settings' && <Dialog title="Settings" onClose={closeDialog}>
      {!!settingsError && <Text accessibilityRole="alert" style={styles.error}>{settingsError}</Text>}
      <NavRow title="Customize Home" icon="view-dashboard-outline" onPress={() => openDialog('customize')} />
      <Toggle title="Require a category" description="For personal and split expenses on this device." value={requireCategory}
        onChange={next => { setRequireCategory(next); persist(categoryKey, next); }} />
      <Toggle title="Haptic feedback" description="Feel taps on supported devices and browsers."
        value={hapticsEnabled} onChange={haptics => {
          updateSettings({ haptics });
          feedbackFor(haptics)('selection');
        }} />
      <Text style={styles.label}>Analytics chart</Text>
      <Chips choices={['Bar', 'Pie'].map(id => ({ id, label: id + ' chart' }))}
        selected={[settings.chart ?? 'Bar']} onSelect={chart => updateSettings({ chart })} />
      <NavRow title="Payment profile" icon="account-cash-outline" onPress={paymentProfile} />
      <NavRow title={userId ? 'Account & sync' : 'Sign in'} icon="account-outline" onPress={() => openDialog(userId ? 'account' : 'signIn')} />
      {userId && available.length > 0 && <NavRow title="Review device data" icon="cellphone-arrow-down" onPress={() => openDialog('imports')} />}
    </Dialog>}
    {dialog?.type === 'customize' && <CustomizeHome settings={home} update={updateHome} onClose={() => openDialog('settings')} />}
    {dialog?.type === 'budget' && <BudgetForm limit={home.limit} update={updateHome} onClose={closeDialog} />}
    {dialog?.type === 'actions' && <Dialog title="Quick actions" onClose={closeDialog}>
      <NavRow title="Add expense" icon="plus" onPress={add} />
      <NavRow title="Create group" icon="account-multiple-plus-outline" onPress={() => openDialog('group')} />
      {userId && <>
        <NavRow title="Add income" icon="cash-plus" onPress={() => openDialog('income')} />
        <NavRow title="Record transfer" icon="swap-horizontal" onPress={() => openDialog('transfer')} />
      </>}
    </Dialog>}
    {dialog?.type === 'finances' && <Dialog title="Finances" onClose={closeDialog}>
      <NavRow title="Payment options" icon="wallet-outline" onPress={() => openDialog('options')} />
      <NavRow title="Monthly budget"  icon="bullseye-arrow" onPress={() => openDialog('budget')} />
      <NavRow title="Splits & repayments" icon="account-group-outline" onPress={showSplits} />
      {userId ? <>
        <NavRow title="Monthly recap & income" icon="calendar-month-outline" onPress={() => openDialog('finance')} />
        <NavRow title="Add income" icon="cash-plus" onPress={() => openDialog('income')} />
        <NavRow title="Accounts, cards & loans" icon="credit-card-outline" onPress={() => openDialog('money')} />
        <NavRow title="Net worth & investments" icon="chart-line" onPress={() => openDialog('worth')} />
      </> : <>
        <Text style={styles.small}>Sign in to manage income, accounts, cards, loans and investments.</Text>
        <Button title="Sign in" onPress={() => openDialog('signIn')} />
      </>}
    </Dialog>}
    {dialog?.type === 'options' && !userId && <DeviceOptions onClose={closeDialog} />}
    {dialog?.type === 'account' && <Account session={session} onClose={closeDialog} />}
    {['money','options','transfer'].includes(dialog?.type) && session && <MoneyScreen optionsOnly={dialog.type === 'options'} transfer={dialog.type === 'transfer'} userId={userId} onClose={closeDialog} />}
    {['finance', 'profile', 'income', 'worth'].includes(dialog?.type) && session && <FinanceTools userId={userId}
      initialTab={dialog.type === 'profile' ? 'UPI' : dialog.type === 'worth' ? 'Net worth' : 'Budget'} addIncome={dialog.type === 'income'}
      onClose={closeDialog} />}
    {dialog?.type === 'quick' && <QuickAdd userId={userId} initialMode={dialog.mode} group={dialog.group} onCreated={onCreated} preset={dialog.preset}
      deviceItems={userId ? [] : available} initialPerson={dialog.person} onClose={closeDialog} onSaved={mode => { if (mode === 'Personal') setPersonId(null); setTab(mode === 'Personal' ? 'Home' : 'Split'); refreshCloud(); }} onLocal={saveQuickLocal} />}
    {dialog?.type === 'splitHistory' && <SplitHistory userId={userId} groups={group ? [group] : deviceGroups} groupId={group?.id} onClose={() => openDialog('history')}
      onChanged={items => { if (items) setGroups(items); else refreshCloud(); }}
      onSpend={row => setDialog({ type: 'spend', row })} />}
    {dialog?.type === 'spend' && <SpendingActions row={dialog.row} userId={userId} onClose={returnFromSpend}
      onEdit={edit => setDialog({ type: 'editExpense', ...edit })}
      onOpenGroup={dialog.row.groupTotal && !dialog.row.fromHistory && !historyOpen ? undefined : () => {
        setHistoryOpen(null);
        openGroup(directory.all.find(g => g.id === dialog.row.group.id) ?? dialog.row.group);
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
        returnFromSpend();
      }} />}
    {dialog?.type === 'spendGroup' && <CloudDetail onCreated={onCreated} userId={userId} group={dialog.group}
      onClose={() => { refreshCloud(); closeDialog(); }} />}
    {dialog?.type === 'editExpense' && <QuickAdd group={dialog.group} userId={userId} original={dialog.entry}
      onConvert={async (...args) => setGroups(await convertGuestExpense(...args))}
      onGuestChange={async (entry, changes) => setGroups(await (dialog.group
        ? writeGuestEntry(dialog.group.id, changes, entry) : changeGuestPersonal(entry, changes)))}
      onClose={() => { refreshCloud(); returnFromSpend(); }} />}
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
      {!!profileError && <Text accessibilityRole="alert" style={styles.error}>{profileError}</Text>}
      <Button title="Save profile" onPress={async()=>{try{const v=upiDraft.trim();if(v&&!/^[^@\s]+@[^@\s]+$/.test(v))throw new UserError('Enter a UPI ID such as name@bank.');
        await AsyncStorage.setItem('split-dog-device-upi',v);setGuestUpi(v);setDialog(null);}catch(e){setProfileError(userMessage(e, 'profile'));}}}/>
    </Dialog>}
    {['group','person','rename'].includes(dialog?.type) && <DirectoryDialog type={dialog.type} group={group}
      onClose={closeDialog} onSaved={value => {
        if (dialog.type === 'group') {
          setPersonId(null); setTab('Split'); setActive(userId ? null : value);
        }
        closeDialog();
      }} />}
    {dialog?.type === 'payment' && <PaymentForm upi={guestUpi} group={group} payment={dialog.payment} onClose={() => setDialog(null)} onSave={saveEntry} />}
  </SafeAreaView>
  </RequireCategory.Provider></Directory.Provider>
  </Feedback.Provider>;
}

class ScreenRecovery extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <SafeAreaView style={styles.safe}>
      <View style={styles.content}>
        <Text accessibilityRole="alert" style={styles.section}>This screen couldn’t open.</Text>
        <Text style={styles.body}>Reopen Split Dog and check your latest activity before entering anything again.</Text>
        <Button title="Reopen Split Dog" onPress={() => this.setState({ failed: false })} />
      </View>
    </SafeAreaView>;
  }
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
    resumeGoogleSignIn().catch(issue => setCallbackError(userMessage(issue, 'signIn')));
  }, []);
  return <SafeAreaProvider>
    {!!callbackError && !session && <Text accessibilityRole="alert" style={styles.error}>{callbackError}</Text>}
    <ScreenRecovery>
      {session === undefined ? <ActivityIndicator /> : <Ledger key={session?.user.id ?? 'device'} session={session}
        incomingInvite={invitation} clearInvite={()=>setInvitation(null)} />}
    </ScreenRecovery>
  </SafeAreaProvider>;
}
