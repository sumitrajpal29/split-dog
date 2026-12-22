import { UserError, userMessage } from './errors.js';
import { deviceHistory } from './history';
import { changeGuestPersonal, undoGuestHistory, writeGuestEntry } from './guestStore';
import { ExpenseDays } from './ExpenseDays';
import { deviceDate, groupActivity } from './spending';
import { categoryLabel } from './categories';
import { SpendAction, SpendEditor } from './SpendEditor';
import { validateSpend } from './spendEntry';
import { RequireCategory, rememberCategory } from './CategoryField';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Clipboard, Keyboard, Pressable, Text, View } from 'react-native';
import { enqueueExpense, flushExpenses, pendingExpenses, watchPendingExpenses } from './expenseQueue';
import { supabase } from './supabaseClient';
import { invitationLink } from './invitations';
import { parseMoney, previewSplit, splitAmount, suggestPayments } from './ledger';
import { convertPurchase, splitForEdit, savePrivateDetails, deleteGroupExpense, deletePersonalExpense, savePersonalExpense, splitHistory, listGroups, listGroupExpenses, listRepayments, readGroupBalances, saveGroupExpense, watchLedger } from './ledgerStore';
import { Icon, IconButton, money, moneyId, today, Button, Chips, Dialog, Field, styles } from './ui';

async function request(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export function useSave() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(operation, action = 'save') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (issue) { setError(userMessage(issue, action)); }
    finally { lock.current = false; setBusy(false); }
  }
  return { busy, error, run, clearError: () => setError('') };
}

function TagFields({ tags, onChange }) {
  return Object.entries({ paymentMedium: 'Payment medium', mood: 'Mood after purchase' }).map(([key,label]) =>
    <Field key={key} label={label} maxLength={40} value={tags[key] ?? ''} onChangeText={v => onChange({ ...tags, [key]: v })} />);
}
function cleaned(tags) {
  return Object.fromEntries(Object.entries(tags).map(([k,v]) => [k,v.trim().toLowerCase().replace(/\s+/g,'_') || null]));
}

// Optional lists can fail independently. Keep one-off splits and untracked purchases usable.
function useChoices(userId, kind) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    async function load() {
      try {
        const result = kind === 'groups'
          ? (await listGroups(supabase)).filter(group => group.kind === 'named')
          : await request(supabase.from('money_accounts').select('id,name').eq('owner_id', userId));
        if (active) { setItems(result); setError(''); }
      } catch (issue) {
        if (active) setError(userMessage(issue, kind));
      }
    }
    void load();
    return () => { active = false; };
  }, [userId, kind, attempt]);
  const retry = error && userId ? <View style={styles.field}>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
    <Button secondary title={kind === 'groups' ? 'Reload groups' : 'Reload accounts'}
      onPress={() => { setError(''); setAttempt(n => n + 1); }} />
  </View> : null;
  return [items, retry];
}

export function QuickAdd({ userId, group, original, onConvert, onGuestChange, personalOnly, onCreated, preset,
  initialMode = 'Personal', deviceGroups = [], deviceItems = [], onLocal, onSaved, onClose }) {
  const requireCategory = React.useContext(RequireCategory);
  const [mode, setMode] = useState(group ? 'Split' : initialMode);
  const converting = !!original && !group && mode === 'Split';
  const [confirming, setConfirming] = useState(false);
  const [description, setDescription] = useState(original?.description ?? preset?.description ?? '');
  const [amount, setAmount] = useState(() => {
    if (original) return ((original.amount_paise ?? original.amount) / 100).toFixed(2);
    return preset?.amount ? (preset.amount / 100).toFixed(2).replace(/\.00$/, '') : '';
  });
  const [date,setDate] = useState(() => original?.spent_on ?? original?.spentOn ?? (deviceDate(original?.createdAt) || today()));
  const [names,setNames] = useState('');
  const [allocation, setAllocation] = useState(() => ({
    method: original?.mode ?? ({ percent: 'Percent', exact: 'Exact' })[original?.split_method] ?? 'Equal',
    values: original?.values ?? Object.fromEntries((original?.expense_shares ?? []).map(s => [s.member_id,
      ((original.split_method === 'percent' ? s.percentage_basis_points : s.amount_paise) / 100).toFixed(2)])),
    included: original?.shares?.map(s => s.member) ?? original?.expense_shares?.map(s => s.member_id) ?? null,
  }));
  const [draft, setDraft] = useState(null);
  const { method, values, included } = draft ?? allocation;
  const [savedGroups, groupWarning] = useChoices(group || personalOnly ? null : userId, 'groups');
  const [chosen,setChosen]=useState(null);
  const groupChoices = userId ? savedGroups : deviceGroups.filter(item => item.kind !== 'one_off');
  const named = groupChoices.find(item => item.id === chosen);
  const selectedGroup = group ?? (named?.group_members
    ? { ...named, members: named.group_members.map(member => ({ ...member, name: member.display_name })) }
    : named);
  const [payer,setPayer] = useState(original?.payer_id ?? original?.payer ?? null);
  const note = group && userId ? original?.shared_expense_notes?.[0] : original;
  const [tags,setTags] = useState({
    category: (original ? note?.category : preset?.category) ?? '', mood: note?.mood ?? '',
    paymentMedium: note?.payment_medium ?? note?.paymentMedium ?? '',
  });
  const sharedFields = JSON.stringify([description, amount, date, payer, method, included, values]);
  const initialFields = useRef(sharedFields);
  const savedTags = useRef(JSON.stringify(cleaned(tags)));
  const [sheet, setSheet] = useState(null);
  const [account,setAccount]=useState(original?.account_id ?? original?.accountId ?? null);
  const [accounts, accountWarning] = useChoices(userId, 'accounts');
  const [entryId] = useState(moneyId);
  const [groupId] = useState(moneyId);
  const ids = useRef(new Map());
  const people = ['You', ...names.split(',').map(v => v.trim()).filter(Boolean)];
  const members = selectedGroup?.members ?? people.map((name, index) => {
    const key = JSON.stringify([name, people.indexOf(name) === index ? 0 : index]);
    if (!ids.current.has(key)) ids.current.set(key,moneyId());
    return { id: ids.current.get(key), name };
  });
  const self = userId && selectedGroup ? members.find(m => m.user_id === userId)?.id
    : selectedGroup?.self ?? members[0]?.id;
  const paidBy = members.some(m => m.id===payer) ? payer : self;
  const total = parseMoney(amount);
  const participants=members.filter(m=>!included||included.includes(m.id));
  const { shares, error: splitError, difference } = previewSplit(total, method, participants.map(m => m.id), values);
  const operation = useSave();
  const { error,busy,run } = operation;
  async function saveNotes(details) {
    const next = JSON.stringify(details);
    if (savedTags.current === next) return false;
    await savePrivateDetails(supabase, userId, group.id, original.id, details);
    savedTags.current = next;
    void rememberCategory(userId, details.category);
    return true;
  }
  async function save() {
    validateSpend({ description, amount, date, category: tags.category, requireCategory });
    const details=cleaned(tags);
    if (Object.values(details).some(v=>v && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(v))) throw new UserError('Use letters, digits, spaces or hyphens for private details.');
    if (mode==='Personal') {
      const entry = {id:entryId,description:description.trim(),amount:total,spentOn:date,accountId:account};
      if (original) {
        const changes = { ...entry, ...details, id: original.id };
        if (userId) await savePersonalExpense(supabase, userId, { ...changes, updatedAt: original.updated_at });
        else await onGuestChange(original, changes);
        void rememberCategory(userId, details.category);
        onClose();
        return;
      }
      if (!userId) {
        const saved = { ...entry, ...details, kind: 'personal', createdAt: Date.now() };
        await onLocal(saved);
        onCreated?.({ id: entry.id, description: entry.description, amount: total,
          undo: () => changeGuestPersonal(saved, null) });
        void rememberCategory(null, details.category);
        return;
      }
      const created = await enqueueExpense(userId, { mode, entry, details });
      onCreated?.(created);
    } else {
      // A private-only edit must never rebalance a split or write group history.
      if (userId && group && original && sharedFields === initialFields.current) {
        await saveNotes(details);
        onClose();
        return;
      }
      if (chosen && !selectedGroup) throw new UserError('Group unavailable. Choose a group again.');
      if (members.length < 2) throw new UserError('Add at least one other person to split this expense.');
      if (!selectedGroup && new Set(members.map(m => m.name.toLowerCase())).size !== members.length)
        throw new UserError('Use a different name for each person. You’re already included.');
      if (members.some(m => m.name.length > 100)) throw new UserError('Keep each name within 100 characters.');
      if (!participants.length) throw new UserError('Select at least one person under Split between.');
      const entry={id:converting ? entryId : original?.id??entryId,updatedAt:original?.updated_at,kind:'expense',createdAt:original?.createdAt ?? Date.now(),description:description.trim(),spentOn:date,amount:total,
        payer:paidBy,mode:method,values,shares:splitAmount(total,method,participants.map(m=>m.id),values)};
      const ledger={id:groupId,name:entry.description,kind:'one_off',self,members,entries:[entry]};
      if (converting) {
        if (!confirming) { setConfirming(true); return; }
        if (userId) {
          await convertPurchase(supabase, original, entry, selectedGroup?.id ?? null, members, self, details, account);
        } else {
          await onConvert(original, selectedGroup, { ...entry, ...details, accountId: paidBy === self ? account : null }, ledger);
        }
        void rememberCategory(userId, details.category);
        onClose();
        return;
      }
      if (!userId) {
        entry.category = details.category;
        if (original) {
          await onGuestChange(original, { ...original, ...entry });
          onClose();
        } else {
          const groupId = selectedGroup?.id ?? ledger.id;
          if (selectedGroup) await onLocal(entry, groupId);
          else await onLocal(ledger);
          onCreated?.({ id: entry.id, description: entry.description, amount: total,
            undo: () => writeGuestEntry(groupId, null, entry) });
        }
        void rememberCategory(null, details.category);
        return;
      }
      if (original) {
        const notesChanged = await saveNotes(details);
        try { await saveGroupExpense(supabase, group.id, entry); }
        catch (issue) {
          if (notesChanged) throw new UserError('Your private details were saved. We couldn’t confirm the bill changes. Check group activity before editing again.');
          throw issue;
        }
        onClose();
        return;
      }
      const created = await enqueueExpense(userId,{mode:'Split',entry,details,groupId:selectedGroup?.id??groupId,
        members:selectedGroup?null:members,self,accountId:paidBy===self?account:null});
      onCreated?.(created);
    }
    void rememberCategory(userId, details.category);
    onSaved?.(mode);
    onClose();
  }
  if (confirming) return <Dialog title="Save as split?" onClose={() => { if (!busy) setConfirming(false); }}>
    <View style={styles.card}>
      <Text style={styles.label}>{description.trim()} · {money(total)}</Text>
      <Text style={styles.body}>{selectedGroup?.name ?? members.map(m => m.name).join(', ')}</Text>
      <Text style={styles.body}>Paid by {members.find(m => m.id === paidBy)?.name} · {date}</Text>
      <Text style={styles.label}>Your share · {money(shares?.find(s => s.member === self)?.amount ?? 0)}</Text>
    </View>
    <Text style={styles.body}>This replaces your personal purchase. Group members can see the bill and shares. Your category and notes stay private.</Text>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title={busy ? 'Saving…' : 'Confirm split'} disabled={busy} onPress={() => run(save, 'convert')} />
    <Button secondary title="Back to edit" disabled={busy} onPress={() => setConfirming(false)} />
  </Dialog>;
  function openSheet(title) {
    Keyboard.dismiss();
    operation.clearError();
    setDraft(title === 'Split between' ? allocation : null);
    setSheet(title);
  }
  function chooseGroup(id) {
    if (chosen !== id) {
      setChosen(id);
      setPayer(null);
      setAllocation({ method, included: null, values: {} });
    }
    if (id) openSheet(null);
  }
  const split = mode === 'Split';
  const canFund = !split || ((!original || converting) && paidBy === self);
  const accountName = canFund && accounts.find(a => a.id === account)?.name;
  const showDetails = !split || userId || converting;
  const hasPeople = selectedGroup || members.length > 1;
  const memberChoices = members.map(m => ({ id: m.id, label: m.id === self ? 'You' : m.name }));
  const payerName = memberChoices.find(m => m.id === paidBy)?.label;
  const who = selectedGroup?.name ?? (hasPeople ? people.join(', ') : 'Choose people or group');
  const breakdown = shares?.map((share, i) => participants[i].name + ' ' + money(share.amount)).join(' · ');
  function splitHint() {
    if (difference) {
      const gap = method === 'Percent' ? Math.abs(difference) / 100 + '%' : money(Math.abs(difference));
      return gap + (difference > 0 ? ' left to split.' : ' over the total.');
    }
    return splitError || breakdown || 'Enter an amount to see each share.';
  }
  const panel = <>
    {sheet === 'Split with' && <>
      {groupWarning}
      {!!groupChoices.length && <Chips choices={[{ id: 'people', label: 'With people' },
        ...groupChoices.map(g => ({ id: g.id, label: g.name }))]} selected={[chosen ?? 'people']}
        onSelect={id => chooseGroup(id === 'people' ? null : id)} />}
      {!selectedGroup && <>
        <Field label="Split with" placeholder="Ravi, Ananya" maxLength={500} value={names}
          onChangeText={setNames} autoFocus={!groupChoices.length} />
        <Text style={styles.small}>Separate names with commas. You’re already included.</Text>
      </>}
    </>}
    {sheet === 'Paid by' && <Chips choices={memberChoices} selected={[paidBy]}
      onSelect={id => { setPayer(id); openSheet(null); }} />}
    {sheet === 'Split between' && <>
      {selectedGroup && <Chips choices={memberChoices} selected={participants.map(m => m.id)}
        onSelect={id => {
          const list = included ?? members.map(m => m.id);
          setDraft({ ...draft, included: list.includes(id) ? list.filter(v => v !== id) : [...list, id] });
        }} />}
      <Text style={styles.label}>Split method</Text>
      <Chips choices={['Equal','Exact','Percent'].map(id => ({ id, label: id }))}
        selected={[method]} onSelect={id => { if (id !== method) setDraft({ ...draft, method: id, values: {} }); }} />
      {method !== 'Equal' && participants.map(m => <Field key={m.id} numeric
        label={m.name + (method === 'Exact' ? ' (₹)' : ' (%)')} value={values[m.id] ?? ''}
        onChangeText={v => setDraft({ ...draft, values: { ...values, [m.id]: v } })} />)}
      <Text accessibilityLiveRegion="polite" style={styles.small}>{splitHint()}</Text>
    </>}
    {sheet === 'Private details' && <>
      <Text style={styles.small}>Only you can see these details.</Text>
      {canFund && accountWarning}
      {canFund && accounts.length > 0 && <>
        <Text style={styles.label}>Payment account</Text>
        <Chips choices={[{ id: 'none', label: 'Untracked' }, ...accounts.map(a => ({ id: a.id, label: a.name }))]}
          selected={[account ?? 'none']} onSelect={id => setAccount(id === 'none' ? null : id)} />
      </>}
      <TagFields tags={tags} onChange={setTags} />
    </>}
  </>;
  return <SpendEditor userId={userId} deviceItems={deviceItems} editing={!!original}
    mode={mode} onMode={group || personalOnly ? null : next => { operation.clearError(); setMode(next); }}
    amount={amount} setAmount={next => { operation.clearError(); setAmount(next); }}
    description={description} setDescription={next => { operation.clearError(); setDescription(next); }}
    date={date} setDate={setDate} category={tags.category} setCategory={category => setTags({ ...tags, category })}
    detailsLabel={showDetails ? accountName || (tags.mood || tags.paymentMedium ? 'Details •' : 'More') : null}
    sheet={sheet} openSheet={openSheet} panel={panel} onClose={onClose} busy={busy} error={error}
    doneDisabled={!!draft && !!splitError} onDone={() => { if (draft && !splitError) setAllocation(draft); }}
    saveLabel={converting ? 'Save as split' : original ? 'Save changes' : split ? 'Save split' : 'Save spend'}
    onSave={() => run(save)}
    deleteAction={original && !converting && <DeleteExpense operation={operation} entry={original} shared={!!group} onDelete={async () => {
      if (!userId) await onGuestChange(original, null);
      else if (group) await deleteGroupExpense(supabase, group.id, original);
      else await deletePersonalExpense(supabase, userId, original);
      onClose();
    }} />}>
    {split && <>
      {group ? <Text style={styles.label}>{group.name}</Text>
        : <SpendAction icon="account-group-outline" title={who} selected dropdown
          label={'Split with, ' + who} onPress={() => openSheet('Split with')} />}
      {hasPeople && <>
        <View style={styles.wrap}>
          <SpendAction title={'Paid by ' + (payerName ?? '…')} dropdown onPress={() => openSheet('Paid by')} />
          <SpendAction title={method + ' split · ' + participants.length} dropdown onPress={() => openSheet('Split between')} />
        </View>
        {!!breakdown && <Text numberOfLines={2} style={styles.small}>{breakdown}</Text>}
      </>}
    </>}
  </SpendEditor>;
}

export function SplitSummary({ balances }) {
  const owed = balances?.reduce((sum, amount) => sum + Math.max(0, amount), 0);
  const owe = balances?.reduce((sum, amount) => sum + Math.max(0, -amount), 0);
  return <View style={[styles.summary, styles.row]}>
    <View style={styles.flex}><Text style={styles.small}>You owe</Text>
      <Text style={styles.summaryAmount}>{owe == null ? '—' : money(owe)}</Text></View>
    <View style={styles.flex}><Text style={styles.small}>You’re owed</Text>
      <Text style={styles.summaryAmount}>{owed == null ? '—' : money(owed)}</Text></View>
  </View>;
}

export function SplitRow({ name, detail, balance, onPress }) {
  const value = balance == null ? '' : balance < 0 ? 'You owe' : balance > 0 ? 'You’re owed' : 'Settled';
  return <Pressable accessibilityRole="button" onPress={onPress} style={[styles.listRow, styles.row]}>
    <View style={styles.flex}><Text style={styles.label}>{name}</Text><Text style={styles.small}>{detail}</Text></View>
    <View style={styles.trailing}>
      <Text style={styles.small}>{value}</Text>
      {!!balance && <Text style={styles.label}>{money(Math.abs(balance))}</Text>}
    </View>
  </Pressable>;
}

export function CloudLedgers({ userId, revision, onCreated }) {
  const [groups, setGroups] = useState(null);
  const [group, setGroup] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (group) return;
    let current = true;
    let version = 0;
    async function refresh() {
      const ticket = ++version;
      try {
        const rows = await listGroups(supabase);
        if (!current || ticket !== version) return;
        setGroups(previous => rows.map(row => ({
          ...row, balance: previous?.find(item => item.id === row.id)?.balance,
        })));
        const balances = new Map();
        // Limit concurrent requests while reusing the existing group balance calculation.
        for (let start = 0; start < rows.length; start += 6) {
          const batch = rows.slice(start, start + 6);
          await Promise.all(batch.map(async row => {
            const self = row.group_members.find(member => member.user_id === userId);
            const values = await readGroupBalances(supabase, row.id);
            balances.set(row.id, Number(values.find(value => value.member_id === self?.id)?.balance_paise ?? 0));
          }));
          if (!current || ticket !== version) return;
        }
        setGroups(rows.map(row => ({ ...row, balance: balances.get(row.id) })));
        setError('');
      } catch (issue) {
        if (current && ticket === version) setError(userMessage(issue, 'groups'));
      }
    }
    void refresh();
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { current = false; foreground.remove(); };
  }, [userId, revision, retry, group]);
  const balances = groups?.every(row => row.balance != null) ? groups.map(row => row.balance) : undefined;
  return <>
    <SplitSummary balances={balances} />
    <Text style={styles.section}>Groups &amp; one-offs</Text>
    {!!error && <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="Retry" secondary onPress={() => setRetry(n => n + 1)} /></>}
    {!groups && !error && <ActivityIndicator />}
    {groups?.length === 0 && <Text style={styles.small}>Your groups and one-off splits will appear here.</Text>}
    {groups?.map(row => <SplitRow key={row.id} name={row.name} balance={row.balance}
      detail={row.kind === 'one_off' ? 'One-off split' : row.group_members.length + ' members'}
      onPress={() => setGroup({ id: row.id, name: row.name, creator: row.created_by,
        members: row.group_members.map(member => ({ ...member, name: member.display_name })) })} />)}
    {group && <CloudDetail userId={userId} group={group} onClose={() => setGroup(null)} onCreated={onCreated} />}
  </>;
}

export function CreatedNotice({ created, onDismiss, onUndone, masked = false }) {
  const { busy, error, run } = useSave();
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);
  useEffect(() => {
    if (busy || error) return;
    const timer = setTimeout(() => dismiss.current(), 6000);
    return () => clearTimeout(timer);
  }, [created, busy, error]);
  return <View style={styles.summary}>
    <View style={styles.row}>
      <View style={styles.flex} accessibilityLiveRegion="polite">
        <Text numberOfLines={1} style={styles.label}>{created.description} · {masked ? '••••' : money(created.amount)}</Text>
        <Text style={styles.small}>{created.pending ? 'Saved on device · Sync pending' : 'Expense added'}</Text>
      </View>
      {error ? <Button secondary title="Dismiss" onPress={onDismiss} />
        : !!created.undo && <Button secondary title={busy ? 'Undoing…' : 'Undo'} disabled={busy}
          onPress={() => run(async () => {
            const items = await created.undo();
            onDismiss();
            onUndone?.(items);
          }, 'undo')} />}
    </View>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

export function CloudDetail({ userId, group: initialGroup, onClose, onCreated }) {
  const [created, setCreated] = useState(null);
  const [group,setGroup]=useState(initialGroup);
  const [data,setData]=useState(null);
  const [revision,setRevision]=useState(0);
  const [pages,setPages]=useState(1);
  const [add,setAdd]=useState(false);
  const [pay,setPay]=useState(null);
  const [selected, setSelected] = useState(null);
  const [invite,setInvite]=useState('');
  const [showInvites,setShowInvites]=useState(false);
  const [loadError,setLoadError]=useState('');
  useEffect(()=>{
    let alive=true;
    let version=0;
    async function history(list) {
      let cursor=null, all=[];
      for(let i=0;i<pages;i++){const page=await list(supabase,group.id,cursor);all=all.concat(page.items);cursor=page.nextCursor;if(!cursor)break;}
      return {all,more:!!cursor};
    }
    async function refresh(){
      const ticket=++version;
      try{
        const [expenses,payments,balances,members]=await Promise.all([history(listGroupExpenses),history(listRepayments),readGroupBalances(supabase,group.id),
          request(supabase.from('group_members').select('id,user_id,display_name').eq('group_id',group.id))]);
        if(alive && ticket===version){setGroup(g=>({...g,members:members.map(m=>({...m,name:m.display_name}))}));setData({expenses,payments,balances});setLoadError('');}
      }catch(e){if(alive && ticket===version)setLoadError(userMessage(e, 'activity'));}
    }
    void refresh();const stop=watchLedger(supabase,{groupId:group.id},refresh);
    return ()=>{alive=false;stop();};
  },[group.id,revision,pages]);
  const refresh=()=>{setAdd(false);setPay(null);setRevision(n=>n+1);};
  const member=id=>group.members.find(m=>m.id===id)?.name;
  if(add) return <QuickAdd original={add===true?null:add} userId={userId} group={group} onClose={refresh}
    onCreated={notice => {
      setCreated(notice);
      onCreated?.({ ...notice, inGroupDialog: true });
    }} />;
  if (selected) return <SpendingActions userId={userId} row={selected} onClose={() => setSelected(null)}
    onEdit={edit => { setSelected(null); setGroup(edit.group); setAdd(edit.entry); }}
    onDelete={async () => {
      await deleteGroupExpense(supabase, group.id, selected.original);
      setSelected(null);
      refresh();
    }} />;
  if(pay) return <Settlement userId={userId} group={group} payment={pay} onClose={refresh} />;
  return <Dialog title={group.name} onClose={onClose}>
    {created && <CreatedNotice created={created} onDismiss={() => setCreated(null)} onUndone={refresh} />}
    <Button icon="plus" title="Add expense" onPress={() => { setCreated(null); setAdd(true); }} />
    {group.creator===userId && group.members.some(m=>!m.user_id) && <Button secondary title="Invite a participant" onPress={()=>setShowInvites(!showInvites)} />}
    {showInvites && <><Text style={styles.small}>Choose who will receive this single-use code. Send it privately. It expires in 24 hours.</Text>
      {group.members.filter(m=>!m.user_id).map(m=><Button key={m.id} secondary title={'Invite '+m.name} onPress={async()=>{try{setInvite(await request(supabase.rpc('invite_split_member',{p_group:group.id,p_member:m.id})));}catch(e){setLoadError(userMessage(e, 'invite'));}}} />)}
      {!!invite && <><Text selectable>{invite}</Text><Button secondary title="Copy invitation code" onPress={()=>Clipboard.setString(invite)} /><Button secondary title="Copy invitation link" onPress={()=>Clipboard.setString(invitationLink(invite))} /></>}</>}
    {!!loadError && <><Text accessibilityRole="alert" style={styles.error}>{loadError}</Text><Button title="Retry" onPress={refresh} /></>}
    {!data && !loadError && <ActivityIndicator />}
    {data && <>
      {data.balances.map(b=><Text key={b.member_id} style={styles.body}>{member(b.member_id)} · {b.balance_paise<0?'owes':'gets'} {money(Math.abs(b.balance_paise))}</Text>)}
      {suggestPayments(Object.fromEntries(data.balances.map(b=>[b.member_id,Number(b.balance_paise)]))).map(p=><Button key={p.from+p.to}
        title={member(p.from)+' → '+member(p.to)+' · '+money(p.amount)} onPress={() => { setCreated(null); setPay(p); }} />)}
      <Text style={styles.section}>Activity</Text>
      <ExpenseDays rows={groupActivity(group, [...data.expenses.all, ...data.payments.all]
        .sort((a, b) => b.created_at.localeCompare(a.created_at)), member)} onSpend={row => { setCreated(null); setSelected(row); }} />
      {(data.expenses.more || data.payments.more) && <Button title="Older activity" secondary onPress={()=>setPages(n=>n+1)} />}
    </>}
  </Dialog>;
}

export function SpendingActions({ row, userId, onClose, onEdit, onOpenGroup, onDelete }) {
  const operation = useSave();
  const { busy, error, run } = operation;
  const details = [row.original.payment_medium ?? row.original.paymentMedium, row.original.mood]
    .filter(Boolean).map(categoryLabel).join(' · ');
  return <Dialog title="Expense options" onClose={() => { if (!busy) onClose(); }}>
    <View style={styles.card}>
      <Text style={styles.label}>{row.description}</Text>
      <Text style={styles.body}>{row.day} · {categoryLabel(row.category)}</Text>
      {!!details && <Text style={styles.small}>{details}</Text>}
      <Text style={styles.label}>{row.groupTotal ? 'Split total · ' : row.shared ? 'Your share · ' : ''}{money(row.amount)}</Text>
      {row.shared && <Text style={styles.small}>Bill changes and deletion affect the group. Your category and notes stay private.</Text>}
    </View>
    {row.shared && onOpenGroup && <Button secondary icon="account-group-outline" disabled={busy} title={'Open ' + row.group.name} onPress={onOpenGroup} />}
    <DeleteExpense entry={row.original} shared={row.shared} operation={operation} onDelete={onDelete}>
      <IconButton icon="pencil-outline" disabled={busy} label="Edit expense" onPress={() => run(async () => {
        const edit = row.shared && userId ? await splitForEdit(supabase, row.group, row.original)
          : { group: row.group, entry: row.original };
        onEdit(edit);
      }, 'open')} />
    </DeleteExpense>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </Dialog>;
}

function Settlement({ userId,group,payment,onClose }) {
  const [id]=useState(moneyId);
  const [amount,setAmount]=useState((payment.amount/100).toFixed(2));
  const [details,setDetails]=useState(null);
  const [bank,setBank]=useState(null);
  const mine=group.members.find(m=>m.user_id===userId)?.id;
  const [accounts, accountWarning] = useChoices([payment.from, payment.to].includes(mine) ? userId : null, 'accounts');
  const [message,setMessage]=useState('');
  const { run,error,busy }=useSave();
  useEffect(()=>{let alive=true;request(supabase.rpc('recipient_payment_details',{p_group_id:group.id,p_member_id:payment.to}))
    .then(rows=>{if(alive)setDetails(rows[0]);}).catch(e=>{if(alive)setMessage(userMessage(e, 'paymentDetails'));});return()=>{alive=false;};},[group.id,payment.to]);
  return <Dialog title="Settle up" onClose={onClose}>
    <Text style={styles.body}>{group.members.find(m=>m.id===payment.from)?.name} pays {group.members.find(m=>m.id===payment.to)?.name}</Text>
    <Field label="Amount paid (₹)" numeric value={amount} onChangeText={setAmount} />
    {accountWarning}
    {[payment.from,payment.to].includes(mine)&&accounts.length>0&&<><Text style={styles.label}>{mine===payment.from?'Paid from':'Received into'}</Text><Chips
      choices={[{id:null,label:'Untracked'},...accounts.map(a=>({id:a.id,label:a.name}))]} selected={[bank]} onSelect={setBank}/></>}
    {details && <><Text selectable style={styles.body}>{details.upi_id}</Text>
      <IconButton icon="content-copy" label="Copy UPI ID" onPress={()=>{Clipboard.setString(details.upi_id);setMessage('UPI ID copied');}} /></>}
    {!!message && <Text style={styles.small}>{message}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button disabled={busy} title="Record completed payment" onPress={()=>run(async()=>{
      const units=parseMoney(amount);if(!Number.isSafeInteger(units)||units<=0||units>payment.amount)throw new UserError('Enter an amount within the outstanding balance.');
      await request(supabase.rpc('record_split_payment',{p_group:group.id,p_id:id,p_from:payment.from,p_to:payment.to,p_amount:units,p_account:bank}));onClose();
    }, 'payment')} />
  </Dialog>;
}

export function PendingSync({ userId, onSynced }) {
  const [count,setCount]=useState(null);
  const [syncing, setSyncing] = useState(false);
  const [message,setMessage]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true,running=false;
    async function check(retry = true) {
      if (running) return;
      running = true;
      try {
        const keys = await pendingExpenses(userId);
        if (!active) return;
        setCount(keys.length);
        if (!keys.length) setMessage('');
        if (retry && keys.length) {
          setSyncing(true);
          await flushExpenses(userId);
          const remaining = await pendingExpenses(userId);
          if (active) {
            setCount(remaining.length);
            setMessage('');
            onSynced?.();
          }
        }
      } catch (issue) {
        const remaining = await pendingExpenses(userId).catch(() => null);
        if (active) {
          setCount(remaining?.length ?? 0);
          setMessage(remaining === null ? 'Couldn’t check pending expenses on this device. Retry sync.'
            : remaining.length ? userMessage(issue, 'sync') : '');
        }
      }
      finally { running = false; if (active) setSyncing(false); }
    }
    void check();
    const timer = setInterval(check, 15000);
    const stop = watchPendingExpenses(owner => { if (owner === userId) void check(false); });
    return () => { active = false; clearInterval(timer); stop(); };
  }, [userId, revision, onSynced]);
  const status = message ? 'Retry sync' : count === null ? 'Checking…'
    : syncing ? 'Syncing…' : count ? count + ' pending' : 'Synced';
  return <Pressable accessibilityRole="button" disabled={syncing}
    accessibilityLabel={status + (message ? '. ' + message : '. Refresh')}
    onPress={() => { setRevision(n => n + 1); if (count === 0 && !message) onSynced?.(); }}
    style={({ pressed }) => [styles.withIcon, { minHeight: 44, alignItems: 'center' }, pressed && styles.pressed]}>
    <Icon name={message ? 'cloud-alert-outline' : count === 0 ? 'cloud-check-outline' : 'sync'} size={16} />
    <Text style={message ? styles.error : styles.small}>{status}</Text>
  </Pressable>;
}

export function DeleteExpense({ entry, shared, onDelete, operation, children }) {
  const [confirm, setConfirm] = useState(false);
  const local = useSave();
  const { busy, error, run } = operation ?? local;
  if (!confirm) return <View style={styles.actions}>
    {children}
    <IconButton icon="trash-can-outline" danger disabled={busy} label="Delete expense" onPress={() => setConfirm(true)} />
  </View>;
  return <View style={styles.card}>
    <Text style={styles.label}>Delete {entry.description} · {money(entry.amount_paise ?? entry.amount)}?</Text>
    <Text style={styles.body}>{shared ? 'Balances will update for everyone. Repayments and history will remain.' : 'This cannot be undone.'}</Text>
    {!operation && !!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button secondary disabled={busy} title="Cancel" onPress={() => setConfirm(false)} />
    <Button disabled={busy} title={busy ? 'Deleting…' : 'Confirm delete'} onPress={() => run(onDelete, 'remove')} />
  </View>;
}

function Snapshot({ item, label }) {
  if (!item) return null;
  return <View>
    <Text style={styles.body}>{label}{item.description} · {money(item.amount)}</Text>
    <Text style={styles.small}>{item.day} · Paid by {item.payer} · {item.method}</Text>
    <Text style={styles.small}>{item.shares?.map(s => s.name + ' ' + money(s.amount)).join(' · ')}</Text>
  </View>;
}

function undoMessage(event) {
  if (event.action === 'converted') return 'Remove this split and restore the original personal purchase? Only the original owner can undo this conversion.';
  const item = event.previous ?? event.current_entry;
  const label = item.description + ' · ' + money(item.amount);
  if (event.action === 'added') return 'Delete ' + label + '?';
  const exact = !event.before && item.method.toLowerCase() === 'percent'
    && item.shares[0]?.percentage_basis_points == null;
  return 'Restore ' + label + '?' + (exact ? ' This older record will use exact amounts because percentages were not saved.' : '');
}

export function SplitHistory({ userId, groups, onClose, onChanged, onSpend }) {
  const [pages, setPages] = useState([]);
  const [more, setMore] = useState(!!userId);
  const [confirm, setConfirm] = useState(null);
  const [notice, setNotice] = useState('');
  const { busy, error, run } = useSave();
  const rows = userId ? pages : groups.flatMap(deviceHistory).sort((a,b) => b.happened_at - a.happened_at);
  async function load(reset = false) {
    const page = await splitHistory(supabase, reset ? null : pages.at(-1)?.id);
    setPages(reset ? page : [...pages, ...page]);
    setMore(page.length === 30);
  }
  useEffect(() => { if (userId) void run(() => load(true), 'history'); }, []);

  async function open(event) {
    const group = groups.find(g => g.id === event.group_id);
    if (!event.expense_id) {
      if (event.action === 'deleted') return setConfirm(event);
      throw new UserError('This older record cannot be matched to a unique expense.');
    }
    const entry = userId ? await request(supabase.from('expenses')
      .select('id,description,amount_paise,spent_on,updated_at,payer_id,groups(name,created_by),shared_expense_notes(category)')
      .eq('group_id', event.group_id).eq('id', event.expense_id)
      .eq('shared_expense_notes.owner_id', userId).maybeSingle())
      : group?.entries.find(e => e.id === event.expense_id);
    if (!entry) {
      const last = userId ? await request(supabase.from('split_history').select('*,groups(name)')
        .eq('group_id', event.group_id).eq('expense_id', event.expense_id).order('id',{ascending:false}).limit(1).maybeSingle())
        : rows.find(h => h.group_id === event.group_id && h.expense_id === event.expense_id);
      if (last?.action === 'restored') throw new UserError('This purchase has returned to its owner’s personal expenses.');
      if (last?.action === 'deleted') return setConfirm(last);
      throw new UserError('This expense is no longer available.');
    }
    const target = userId ? { id: event.group_id, name: entry.groups.name, creator: entry.groups.created_by, members: [] } : group;
    const [row] = groupActivity(target, [entry], id => target.members.find(m => m.id === id)?.name);
    onSpend({ ...row, fromHistory: true });
  }

  async function undo(event) {
    if (userId) {
      await request(supabase.rpc('undo_split_history', { p_history: event.id }));
      onChanged();
    } else {
      onChanged(await undoGuestHistory(event, moneyId()));
    }
    setConfirm(null);
    setNotice('Change undone. Balances updated.');
    if (userId) {
      try { await load(true); }
      catch { setPages([]); setMore(true); setNotice('Change undone. Refresh history to see the updated list.'); }
    }
  }
  const dismiss = () => { if (!busy) { setConfirm(null); setNotice(''); } };
  if (confirm) return <Dialog title="Undo change" onClose={dismiss}>
    <Text style={styles.label}>{confirm.groups?.name}</Text>
    <Text style={styles.body}>{undoMessage(confirm)}</Text>
    <Text style={styles.small}>This updates group balances and records a new history entry. Repayments stay unchanged.</Text>
    {userId && ['added','deleted'].includes(confirm.action) && <Text style={styles.small}>Deleted private notes and payment account links cannot be recovered.</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button title="Confirm undo" disabled={busy} onPress={() => run(() => undo(confirm), 'undo')} />
    <Button title="Cancel" secondary disabled={busy} onPress={dismiss} />
  </Dialog>;
  const seen = new Set();
  return <Dialog title="Split changes" onClose={onClose}>
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {rows.map(event => {
      const key = event.group_id + ':' + event.expense_id;
      const superseded = !!event.expense_id && seen.has(key);
      seen.add(key);
      return <View key={event.id ?? event.group_id + ':' + event.position} style={styles.card}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => run(() => open(event), 'open')}>
          <View style={{ minHeight: 48, paddingRight: 58 }}>
            <Text style={styles.label}>{event.actor} {event.action} an expense · {event.groups?.name}</Text>
            <Text style={styles.small}>{new Date(event.happened_at).toLocaleString()}</Text>
          </View>
          <Snapshot item={event.previous} label={event.current_entry ? 'Before · ' : ''} />
          <Snapshot item={event.current_entry} label={event.previous ? 'After · ' : ''} />
          {superseded && <Text style={styles.small}>Only the latest change can be undone.</Text>}
        </Pressable>
        <View style={{ position: 'absolute', top: 12, right: 12 }}>
          <IconButton icon="undo-variant" label={'Undo · ' + (event.current_entry ?? event.previous).description} disabled={busy || superseded || event.action === 'restored'}
            onPress={() => run(async () => setConfirm(event))} />
        </View>
      </View>;
    })}
    {!more && !rows.length && <Text style={styles.body}>New split expenses, edits and deletions will appear here.</Text>}
    {busy && <ActivityIndicator />}
    {more && !busy && <Button secondary title={error ? 'Retry' : 'Older changes'} onPress={() => run(() => load(), 'history')} />}
  </Dialog>;
}
