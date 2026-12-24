import { photoPair } from './photoProcessing';
import { readPhoto } from './photoStore';
import { saveCloudPhoto } from './spendPhotos';
import { UserError, userMessage } from './errors.js';
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { clientForAccount } from './supabaseClient';
import { addGuestItem, importGuestItem } from './guestStore';
import { inviteCode } from './invitations';
import { personKey } from './splitDirectory';
import { savePersonalExpense } from './ledgerStore';
import { Button, Chips, Dialog, Field, money, styles } from './ui';

async function acceptInvite(client, code) {
  const { error } = await client.rpc('accept_split_invite', { p_token: code });
  if (error) throw error;
}

export function JoinGroup({ user, initialCode, onSaved, onClose }) {
  const [value, setValue] = useState(initialCode ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function join() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const code = inviteCode(value);
      if (!code) throw new UserError('Enter the invitation link or code from the group creator.');
      if (user) await acceptInvite(await clientForAccount(user.id), code);
      else await addGuestItem({ id: code, kind: 'invitation', name: 'Group invitation' });
      await onSaved();
    } catch (issue) { setError(userMessage(issue, 'join')); }
    finally { setBusy(false); }
  }
  return <Dialog title="Join group" onClose={() => { if (!busy) onClose(); }}>
    <Field label="Invitation link or code" value={value} onChangeText={setValue}
      maxLength={2048} autoCapitalize="none" autoCorrect={false} />
    <Text style={styles.body}>{user ? 'Accept as ' + user.email + ' to link this participant and their existing splits.' :
      'Save this invitation on this device. Sign in and accept it to access the group.'}</Text>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title={user ? 'Accept invitation' : 'Save invitation'} onPress={join} disabled={busy} />
  </Dialog>;
}

function ImportItem({ item, user, onSaved }) {
  const [self, setSelf] = useState(item.self ?? item.claimSelf ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const group = Array.isArray(item.members);
  async function save() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const client = await clientForAccount(user.id);
      const remaining = await importGuestItem(item.id, user.id, self, async record => {
        if (record.kind === 'invitation') return acceptInvite(client, record.id);
        async function importPhoto(entry, groupId) {
          if (!entry.photoId) return;
          const jpeg = await readPhoto(entry.photoId);
          if (!jpeg) throw new UserError('Couldn’t read the receipt photo on this device.');
          await saveCloudPhoto(client, groupId, entry.id, await photoPair(jpeg), true);
        }
        if (record.kind === 'personal') {
          await savePersonalExpense(client, user.id, { ...record, accountId: null });
          return importPhoto(record, null);
        }
        const members = record.members.map(m => ({ ...m, personId: personKey(record, m) }));
        const entries = record.entries.map(({ accountId, photoId, ...entry }) => entry);
        const { data: groupId, error: issue } = await client.rpc('save_split_ledger', { p_ledger: { ...record, members, entries }, p_self: record.claimSelf, p_import: true });
        if (issue) throw issue;
        for (const entry of record.entries) await importPhoto(entry, groupId);
      });
      onSaved(remaining);
    } catch (issue) { setError(userMessage(issue, 'import')); }
    finally { setBusy(false); }
  }
  return <View style={styles.card}>
    <Text style={styles.label}>{item.description ?? item.name}</Text>
    {group && item.entries.some(e => e.photoId) &&
      <Text style={styles.small}>Each receipt photo will be visible to that bill’s participants.</Text>}
    {group && <><Text style={styles.small}>{item.entries.length} entries · Choose your member</Text>
      <Chips choices={item.members.map(m => ({ id: m.id, label: m.name }))} selected={[self]}
        onSelect={id => { if (!busy && !item.self) setSelf(id); }} /></>}
    {item.kind === 'personal' && <Text style={styles.small}>{money(item.amount)} · {item.spentOn}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button secondary title={item.kind === 'invitation' ? 'Accept invitation' : 'Import to my account'}
      disabled={busy || (group && !self)} onPress={save} />
  </View>;
}

export function GuestImports({ items, user, onSaved, onClose }) {
  return <Dialog title="Review guest data" onClose={onClose}>
    <Text style={styles.body}>Choose what to add to {user.email}. Each completed import moves from this device to your account. Device payment options stay here. Link a synced account after import.</Text>
    {items.length ? items.map(item => <ImportItem key={item.id} item={item} user={user} onSaved={onSaved} />)
      : <Text style={styles.body}>All selected data is saved.</Text>}
  </Dialog>;
}
