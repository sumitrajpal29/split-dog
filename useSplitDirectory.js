import { createContext, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { clientForAccount, supabase } from './supabaseClient';
import { saveGuestRecords, renameGuestGroup } from './guestStore';
import { deviceAccounts, loadDirectory, splitDirectory } from './splitDirectory';
import { UserError, userMessage } from './errors';

export const Directory = createContext(null);

export function useSplitDirectory({ userId, items, setItems, active, revision, refresh, now }) {
  const [synced, setSynced] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const local = useMemo(() => !userId && active ? splitDirectory(items.filter(i => i.members), items.filter(i => i.kind === 'person')) : null,
    [items, userId, active]);
  const accounts = useMemo(() => userId ? [] : deviceAccounts(items, now), [items, userId, now]);
  useEffect(() => {
    if (!active || !userId) return;
    let current = true;
    loadDirectory(supabase, userId).then(result => {
      if (current) { setSynced(result); setError(''); }
    }).catch(e => { if (current) setError(userMessage(e, 'groups')); });
    const sub = AppState.addEventListener('change', state => { if (state === 'active') setRetry(n => n + 1); });
    return () => { current = false; sub.remove(); };
  }, [userId, active, revision, retry]);

  async function addPeople(people) {
    if (!userId) return setItems(await saveGuestRecords(people));
    const client = await clientForAccount(userId);
    const { error } = await client.from('split_people').insert(people.map(({ id, name }) => ({ id, name, owner_id: userId })));
    if (error) throw error;
    refresh();
  }
  async function createGroup(record) {
    if (!userId) { setItems(await saveGuestRecords([record])); return record; }
    const client = await clientForAccount(userId);
    const { data: id, error } = await client.rpc('save_split_ledger', {
      p_ledger: record, p_self: record.self, p_import: false,
    });
    if (error) throw error;
    refresh();
    return id;
  }
  async function rename(group, name) {
    if (!userId) return setItems(await renameGuestGroup(group, name));
    const client = await clientForAccount(userId);
    const { error } = await client.from('groups').update({ name }).eq('id', group.id)
      .eq('created_by', userId).eq('kind', 'named').eq('name', group.name).select('id').single();
    if (error) throw error;
    refresh();
  }
  async function addOption(option) {
    if (userId) throw new UserError('Add a synced account in Finances.');
    setItems(await saveGuestRecords([option]));
  }
  return { ...(local || synced || { all: [], groups: [], people: [] }), accounts,
    loading: !!userId && !synced && !error, error, retry: () => setRetry(n => n + 1),
    addPeople, createGroup, rename, addOption };
}
