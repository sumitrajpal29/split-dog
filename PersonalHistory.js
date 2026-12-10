import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { supabase } from './supabaseClient';
import { listPersonalExpenses, watchLedger } from './ledgerStore';
import { Button, Dialog, money, styles } from './ui';

export function PersonalHistory({ userId, onClose }) {
  const [pages, setPages] = useState(1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let version = 0;
    async function load() {
      const ticket = ++version;
      try {
        let cursor = null;
        const rows = [];
        for (let i = 0; i < pages; i++) {
          const page = await listPersonalExpenses(supabase, userId, cursor);
          rows.push(...page.items);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        if (ticket === version) { setResult({ rows, more: !!cursor }); setError(''); }
      } catch (issue) { if (ticket === version) setError(issue.message); }
    }
    void load();
    const stop = watchLedger(supabase, {userId}, load);
    return () => { version++; stop(); };
  }, [userId, pages, retry]);
  return <Dialog title="Personal expenses" onClose={onClose}>
    {!!error && <><Text style={styles.error}>{error}</Text><Button title="Retry" onPress={()=>setRetry(n=>n+1)} /></>}
    {!result && !error && <ActivityIndicator />}
    {result?.rows.map(e => <View key={e.id} style={styles.card}>
      <Text style={styles.label}>{e.description}</Text>
      <Text style={styles.body}>{money(e.amount_paise)} · {e.spent_on}</Text>
    </View>)}
    {result?.rows.length === 0 && <Text style={styles.body}>Your saved personal expenses will appear here.</Text>}
    {result?.more && <Button title="Older expenses" secondary onPress={()=>setPages(n=>n+1)} />}
  </Dialog>;
}
