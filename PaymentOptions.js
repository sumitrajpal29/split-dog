import React, { useContext, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Directory } from './useSplitDirectory';
import { categoryLabel } from './categories';
import { parseMoney } from './ledger';
import { UserError, userMessage } from './errors';
import { Button, Chips, Dialog, Field, money, moneyId, styles } from './ui';

const moods = [['awful','😫'], ['sad','🙁'], ['neutral','😐'], ['happy','🙂'], ['delighted','😄']];
export const moodLabel = key => moods.find(([id]) => id === key)?.[1] ?? (key ? categoryLabel(key) : '');
const methods = ['cash', 'upi', 'card', 'bank_transfer', 'wallet'];
const label = key => key === 'upi' ? 'UPI' : categoryLabel(key);
export const accountLabel = item => item.name + ' · ' + money(Number(item.balance_paise)) + (item.kind === 'card' ? ' owed' : '');

export function PrivateFields({ tags, onChange, account, onAccount, accounts, canFund }) {
  const change = key => value => onChange({ ...tags, [key]: tags[key] === value ? '' : value });
  const modes = [...new Set([...methods, tags.paymentMedium].filter(Boolean))];
  const oldMood = tags.mood && !moods.some(([id]) => tags.mood === id);
  return <>
    <Text style={styles.label}>Payment mode</Text>
    <Chips choices={modes.map(id => ({ id, label: label(id) }))} selected={[tags.paymentMedium]} onSelect={change('paymentMedium')} />
    {canFund && <>
      <Text style={styles.label}>Paid from</Text>
      {accounts.length ? <Chips choices={[{ id: null, label: 'Untracked' },
        ...accounts.map(item => ({ id: item.id, label: accountLabel(item) }))]}
        selected={[account]} onSelect={onAccount} />
        : <Text style={styles.small}>Set up balances in Finances → Payment options.</Text>}
    </>}
    <Text style={styles.label}>Mood after purchase</Text>
    <View style={[styles.row, { gap: 5 }]}>{moods.map(([key, face]) =>
      <Pressable key={key} accessibilityRole="button" accessibilityLabel={categoryLabel(key)}
        accessibilityState={{ selected: tags.mood === key }} onPress={() => change('mood')(key)}
        style={[styles.flex, styles.chip, { paddingHorizontal: 0, alignItems: 'center' }, tags.mood === key && styles.selected]}>
        <Text style={{ fontSize: 25 }}>{face}</Text>
      </Pressable>)}</View>
    {!!oldMood && <Button secondary title={'Clear previous mood · ' + categoryLabel(tags.mood)} onPress={() => change('mood')(tags.mood)} />}
  </>;
}

export function DeviceOptions({ onClose }) {
  const { accounts, addOption } = useContext(Directory);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      if (!name.trim()) throw new UserError('Enter a name for the payment option.');
      if (accounts.some(a => a.name.toLowerCase() === name.trim().toLowerCase())) throw new UserError('This name is already in use.');
      const opening = parseMoney(amount);
      if (!Number.isSafeInteger(opening)) throw new UserError('Enter an opening balance, including zero if needed.');
      await addOption({ id: moneyId(), kind: 'payment_option', name: name.trim(), opening, createdAt: Date.now() });
      setName(''); setAmount(''); setError('');
    } catch (issue) { setError(userMessage(issue, 'accounts')); }
    finally { setBusy(false); }
  }
  return <Dialog title="Payment options" onClose={onClose}>
    <Text style={styles.small}>Private to this device. Purchases you pay for use the full bill, including splits.</Text>
    {accounts.map(item => <View key={item.id} style={[styles.listRow, styles.row]}>
      <Text style={[styles.label, styles.flex]}>{item.name}</Text>
      <Text style={styles.label}>{money(item.balance_paise)} left</Text>
    </View>)}
    <Text style={styles.section}>New payment option</Text>
    <Field label="Name" value={name} onChangeText={setName} placeholder="Cash, bank or wallet" />
    <Field label="Opening balance (₹)" numeric value={amount} onChangeText={setAmount} placeholder="0" />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button disabled={busy} title="Add payment option" onPress={save} />
  </Dialog>;
}
