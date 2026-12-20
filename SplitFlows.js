import { ExpenseDays } from './ExpenseDays';
import { groupActivity } from './spending';
import { categoryLabel } from './categories';
import { CategoryField, rememberCategory } from './CategoryField';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Clipboard, Pressable, Text, View } from 'react-native';
import { enqueueExpense, flushExpenses, pendingExpenses } from './expenseQueue';
import { supabase } from './supabaseClient';
import { invitationLink } from './invitations';
import { parseMoney, splitAmount, suggestPayments } from './ledger';
import { splitForEdit, savePrivateDetails, deleteGroupExpense, deletePersonalExpense, savePersonalExpense, splitHistory, listGroups, listGroupExpenses, listRepayments, readGroupBalances, saveGroupExpense, watchLedger } from './ledgerStore';
import { money, moneyId, today, Button, Chips, Dialog, Field, styles } from './ui';

async function request(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export function useSave() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(operation) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (issue) { setError(issue.message || 'Could not save. Try again.'); }
    finally { lock.current = false; setBusy(false); }
  }
  return { busy, error, run };
}

function TagFields({ tags, onChange }) {
  return Object.entries({ paymentMedium: 'Payment medium', mood: 'Mood after purchase' }).map(([key,label]) =>
    <Field key={key} label={label} maxLength={40} value={tags[key] ?? ''} onChangeText={v => onChange({ ...tags, [key]: v })} />);
}
function cleaned(tags) {
  return Object.fromEntries(Object.entries(tags).map(([k,v]) => [k,v.trim().toLowerCase().replace(/\s+/g,'_') || null]));
}

export function QuickAdd({ userId, group, original, onPersonalChange, initialMode = 'Personal', deviceGroups = [], onLocal, onSaved, onClose }) {
  const [mode, setMode] = useState(group ? 'Split' : initialMode);
  const [description, setDescription] = useState(original?.description??'');
  const [amount, setAmount] = useState(original?((original.amount_paise ?? original.amount)/100).toFixed(2):'');
  const [date,setDate] = useState(original?.spent_on??original?.spentOn??today());
  const [names,setNames] = useState('');
  const [method,setMethod] = useState(original?({equal:'Equal',percent:'Percent',exact:'Exact'})[original.split_method]:'Equal');
  const [values,setValues] = useState(()=>Object.fromEntries((original?.expense_shares??[]).map(s=>[s.member_id,
    ((original.split_method==='percent'?s.percentage_basis_points:s.amount_paise)/100).toFixed(2)])));
  const [included,setIncluded]=useState(original?.expense_shares?.map(s=>s.member_id)??null);
  const [savedGroups,setSavedGroups]=useState([]);
  const [chosen,setChosen]=useState(null);
  useEffect(()=>{let alive=true;if(!group&&userId)listGroups(supabase).then(gs=>{if(alive)setSavedGroups(gs.filter(g=>g.kind==='named'));}).catch(()=>{});return()=>{alive=false;};},[userId,group?.id]);
  const groupChoices = userId ? savedGroups : deviceGroups.filter(item => item.kind !== 'one_off');
  const named = groupChoices.find(item => item.id === chosen);
  const selectedGroup = group ?? (named?.group_members
    ? { ...named, members: named.group_members.map(member => ({ ...member, name: member.display_name })) }
    : named);
  const [payer,setPayer] = useState(original?.payer_id??null);
  const note = group ? original?.shared_expense_notes?.[0] : original;
  const [tags,setTags] = useState({
    category: note?.category ?? '', mood: note?.mood ?? '',
    paymentMedium: note?.payment_medium ?? note?.paymentMedium ?? '',
  });
  const sharedFields = JSON.stringify([description, amount, date, payer, method, included, values]);
  const initialFields = useRef(sharedFields);
  const savedTags = useRef(JSON.stringify(cleaned(tags)));
  const [detail,setDetail] = useState(false);
  const [account,setAccount]=useState(original?.account_id ?? original?.accountId ?? null);
  const [accounts,setAccounts]=useState([]);
  useEffect(()=>{let active=true;if(userId)supabase.from('money_accounts').select('id,name').eq('owner_id',userId).then(({data})=>{if(active)setAccounts(data??[]);});return()=>{active=false;};},[userId]);
  const [entryId] = useState(moneyId);
  const [groupId] = useState(moneyId);
  const ids = useRef(new Map());
  const people = ['You', ...names.split(',').map(v => v.trim()).filter(Boolean)];
  const members = selectedGroup?.members ?? people.map(name => {
    if (!ids.current.has(name)) ids.current.set(name,moneyId());
    return { id: ids.current.get(name), name };
  });
  const self = userId && selectedGroup ? members.find(m => m.user_id === userId)?.id
    : selectedGroup?.self ?? members[0].id;
  const paidBy = members.some(m => m.id===payer) ? payer : self;
  const total = parseMoney(amount);
  const participants=members.filter(m=>!included||included.includes(m.id));
  let shares;
  try { shares = splitAmount(total,method,participants.map(m=>m.id),values); } catch {}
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
    if (!description.trim() || !Number.isSafeInteger(total) || total<=0 || total>1000000000) throw Error('Enter a description and an amount up to ₹1,00,00,000.');
    const parsed=new Date(date+'T00:00:00Z');
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0,10)!==date) throw Error('Enter a valid date as YYYY-MM-DD.');
    const details=cleaned(tags);
    if (Object.values(details).some(v=>v && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(v))) throw Error('Use letters, digits, spaces or hyphens for private details.');
    if (mode==='Personal') {
      const entry = {id:entryId,description:description.trim(),amount:total,spentOn:date,accountId:account};
      if (original) {
        const changes = { ...entry, ...details, id: original.id };
        if (userId) await savePersonalExpense(supabase, userId, { ...changes, updatedAt: original.updated_at });
        else await onPersonalChange(original, changes);
        void rememberCategory(userId, details.category);
        onClose();
        return;
      }
      if (!userId) { await onLocal({...entry,...details,kind:'personal'}); void rememberCategory(null, details.category); return; }
      await enqueueExpense(userId,{mode,entry,details});
    } else {
      // A private-only edit must never rebalance a split or write group history.
      if (original && sharedFields === initialFields.current) {
        await saveNotes(details);
        onClose();
        return;
      }
      if (members.length<2 || (!selectedGroup && new Set(members.map(m=>m.name.toLowerCase())).size!==members.length)) throw Error('Add at least one other person and use distinct names.');
      const entry={id:original?.id??entryId,updatedAt:original?.updated_at,kind:'expense',createdAt:Date.now(),description:description.trim(),spentOn:date,amount:total,
        payer:paidBy,mode:method,values,shares:splitAmount(total,method,participants.map(m=>m.id),values)};
      const ledger={id:groupId,name:entry.description,kind:'one_off',self,members,entries:[entry]};
      if (!userId) { entry.category = details.category; await (selectedGroup ? onLocal(entry, selectedGroup.id) : onLocal(ledger)); void rememberCategory(null, details.category); return; }
      if (original) {
        const notesChanged = await saveNotes(details);
        try { await saveGroupExpense(supabase, group.id, entry); }
        catch (issue) {
          if (notesChanged) throw Error('Private details saved. Split changes failed. ' + issue.message);
          throw issue;
        }
        onClose();
        return;
      }
      await enqueueExpense(userId,{mode:'Split',entry,details,groupId:selectedGroup?.id??groupId,
        members:selectedGroup?null:members,self,accountId:paidBy===self?account:null});
    }
    void rememberCategory(userId, details.category);
    onSaved?.(mode);
    onClose();
  }
  return <Dialog title={original ? "Edit expense" : group?.name ?? (mode === 'Split' ? 'Add split' : 'Add expense')} onClose={()=>{if(!busy)onClose();}}>
    {!group && !original && <Chips choices={['Personal','Split'].map(id=>({id,label:id}))} selected={[mode]} onSelect={setMode} />}
    <Field label="Amount (₹)" numeric value={amount} onChangeText={setAmount} />
      <Field label="Description" value={description} onChangeText={setDescription} placeholder="Lunch" />
      <Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} />
      {mode === 'Split' && userId && <Text style={styles.small}>Only you can see your category and private details.</Text>}
      <CategoryField userId={userId} value={tags.category} onChange={category => setTags({ ...tags, category })} />
      {mode==='Split' && <>
        {!group && !!groupChoices.length && <Chips choices={[{id:null,label:'With people'},...groupChoices.map(g=>({id:g.id,label:g.name}))]} selected={[chosen]} onSelect={id=>{setChosen(id);setIncluded(null);setPayer(null);}} />}
        {!selectedGroup && <Field label="Split with" placeholder="Ravi, Ananya" maxLength={500} value={names} onChangeText={setNames} />}
        <Text style={styles.label}>Paid by</Text>
        <Chips choices={members.map(m=>({id:m.id,label:m.name}))} selected={[paidBy]} onSelect={setPayer} />
        <Chips choices={['Equal','Exact','Percent'].map(id=>({id,label:id}))} selected={[method]} onSelect={setMethod} />
        {selectedGroup && <><Text style={styles.label}>Split between</Text><Chips choices={members.map(m=>({id:m.id,label:m.name}))}
          selected={participants.map(m=>m.id)} onSelect={id=>setIncluded(p=>{const list=p??members.map(m=>m.id);return list.includes(id)?list.filter(v=>v!==id):[...list,id];})}/></>}
        {method!=='Equal' && participants.map(m=><Field key={m.id} numeric label={m.name+(method==='Exact'?' (₹)':' (%)')} value={values[m.id] ?? ''} onChangeText={v=>setValues({...values,[m.id]:v})} />)}
        {shares && <Text style={styles.small}>{shares.map((s,i)=>participants[i].name+' '+money(s.amount)).join(' · ')}</Text>}
      </>}
      {(mode==='Personal' || userId) && <><Button title={detail?'Hide private details':'Add private details'} secondary onPress={()=>setDetail(!detail)} />
        {detail && <><TagFields tags={tags} onChange={setTags} />
          {(mode==='Personal'||(!original && paidBy===self))&&accounts.length>0&&<><Text style={styles.label}>Payment account</Text>
          <Chips choices={[{id:null,label:'Untracked'},...accounts.map(a=>({id:a.id,label:a.name}))]} selected={[account]} onSelect={setAccount}/></>}</>}</>}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <Button title={busy?'Saving…':original?'Save changes':!userId?'Save on this device':mode==='Personal'?'Save personal expense':'Save split'} disabled={busy} onPress={()=>run(save)} />
    {original && <DeleteExpense operation={operation} entry={original} shared={!!group} onDelete={async () => {
      if (group) await deleteGroupExpense(supabase, group.id, original);
      else if (userId) await deletePersonalExpense(supabase, userId, original);
      else await onPersonalChange(original, null);
      onClose();
    }} />}
  </Dialog>;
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

export function CloudLedgers({ userId, revision, onAdd }) {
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
        if (current && ticket === version) setError(issue.message || 'Could not load splits.');
      }
    }
    void refresh();
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { current = false; foreground.remove(); };
  }, [userId, revision, retry, group]);
  const balances = groups?.every(row => row.balance != null) ? groups.map(row => row.balance) : undefined;
  return <>
    <SplitSummary balances={balances} />
    <Button title="+ Add split" onPress={onAdd} />
    <Text style={styles.section}>Groups &amp; one-offs</Text>
    {!!error && <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="Retry" secondary onPress={() => setRetry(n => n + 1)} /></>}
    {!groups && !error && <ActivityIndicator />}
    {groups?.length === 0 && <Text style={styles.small}>Your groups and one-off splits will appear here.</Text>}
    {groups?.map(row => <SplitRow key={row.id} name={row.name} balance={row.balance}
      detail={row.kind === 'one_off' ? 'One-off split' : row.group_members.length + ' members'}
      onPress={() => setGroup({ id: row.id, name: row.name, creator: row.created_by,
        members: row.group_members.map(member => ({ ...member, name: member.display_name })) })} />)}
    {group && <CloudDetail userId={userId} group={group} onClose={() => setGroup(null)} />}
  </>;
}

export function CloudDetail({ userId,group: initialGroup,onClose }) {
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
      }catch(e){if(alive && ticket===version)setLoadError(e.message);}
    }
    void refresh();const stop=watchLedger(supabase,{groupId:group.id},refresh);
    return ()=>{alive=false;stop();};
  },[group.id,revision,pages]);
  const refresh=()=>{setAdd(false);setPay(null);setRevision(n=>n+1);};
  const member=id=>group.members.find(m=>m.id===id)?.name;
  if(add) return <QuickAdd original={add===true?null:add} userId={userId} group={group} onClose={refresh} />;
  if (selected) return <SpendingActions userId={userId} row={selected} onClose={() => setSelected(null)}
    onEdit={edit => { setSelected(null); setGroup(edit.group); setAdd(edit.entry); }}
    onDelete={async () => {
      await deleteGroupExpense(supabase, group.id, selected.original);
      setSelected(null);
      refresh();
    }} />;
  if(pay) return <Settlement userId={userId} group={group} payment={pay} onClose={refresh} />;
  return <Dialog title={group.name} onClose={onClose}>
    <Button title="Add expense" onPress={()=>setAdd(true)} />
    {group.creator===userId && group.members.some(m=>!m.user_id) && <Button secondary title="Invite a participant" onPress={()=>setShowInvites(!showInvites)} />}
    {showInvites && <><Text style={styles.small}>Choose who will receive this single-use code. Send it privately. It expires in 24 hours.</Text>
      {group.members.filter(m=>!m.user_id).map(m=><Button key={m.id} secondary title={'Invite '+m.name} onPress={async()=>{try{setInvite(await request(supabase.rpc('invite_split_member',{p_group:group.id,p_member:m.id})));}catch(e){setLoadError(e.message);}}} />)}
      {!!invite && <><Text selectable>{invite}</Text><Button secondary title="Copy invitation code" onPress={()=>Clipboard.setString(invite)} /><Button secondary title="Copy invitation link" onPress={()=>Clipboard.setString(invitationLink(invite))} /></>}</>}
    {!!loadError && <><Text style={styles.error}>{loadError}</Text><Button title="Retry" onPress={refresh} /></>}
    {!data && !loadError && <ActivityIndicator />}
    {data && <>
      {data.balances.map(b=><Text key={b.member_id} style={styles.body}>{member(b.member_id)} · {b.balance_paise<0?'owes':'gets'} {money(Math.abs(b.balance_paise))}</Text>)}
      {suggestPayments(Object.fromEntries(data.balances.map(b=>[b.member_id,Number(b.balance_paise)]))).map(p=><Button key={p.from+p.to}
        title={member(p.from)+' → '+member(p.to)+' · '+money(p.amount)} onPress={()=>setPay(p)} />)}
      <Text style={styles.section}>Activity</Text>
      <ExpenseDays rows={groupActivity(group, [...data.expenses.all, ...data.payments.all]
        .sort((a, b) => b.created_at.localeCompare(a.created_at)), member)} onSpend={setSelected} />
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
    {row.shared && onOpenGroup && <Button secondary disabled={busy} title={'Open ' + row.group.name} onPress={onOpenGroup} />}
    <Button disabled={busy} title="Edit expense" onPress={() => run(async () => {
      const edit = row.shared && userId ? await splitForEdit(supabase, row.group, row.original)
        : { group: row.group, entry: row.original };
      onEdit(edit);
    })} />
    <DeleteExpense entry={row.original} shared={row.shared} operation={operation} onDelete={onDelete} />
    {!!error && <Text style={styles.error}>{error}</Text>}
  </Dialog>;
}

function Settlement({ userId,group,payment,onClose }) {
  const [id]=useState(moneyId);
  const [amount,setAmount]=useState((payment.amount/100).toFixed(2));
  const [details,setDetails]=useState(null);
  const [bank,setBank]=useState(null);
  const [accounts,setAccounts]=useState([]);
  const mine=group.members.find(m=>m.user_id===userId)?.id;
  useEffect(()=>{let live=true;supabase.from('money_accounts').select('id,name').eq('owner_id',userId)
    .then(({data})=>{if(live)setAccounts(data??[]);});return()=>{live=false;};},[userId]);
  const [message,setMessage]=useState('');
  const { run,error,busy }=useSave();
  useEffect(()=>{let alive=true;request(supabase.rpc('recipient_payment_details',{p_group_id:group.id,p_member_id:payment.to}))
    .then(rows=>{if(alive)setDetails(rows[0]);}).catch(e=>{if(alive)setMessage(e.message);});return()=>{alive=false;};},[group.id,payment.to]);
  return <Dialog title="Settle up" onClose={onClose}>
    <Text style={styles.body}>{group.members.find(m=>m.id===payment.from)?.name} pays {group.members.find(m=>m.id===payment.to)?.name}</Text>
    <Field label="Amount paid (₹)" numeric value={amount} onChangeText={setAmount} />
    {[payment.from,payment.to].includes(mine)&&accounts.length>0&&<><Text style={styles.label}>{mine===payment.from?'Paid from':'Received into'}</Text><Chips
      choices={[{id:null,label:'Untracked'},...accounts.map(a=>({id:a.id,label:a.name}))]} selected={[bank]} onSelect={setBank}/></>}
    {details && <><Text selectable style={styles.body}>{details.upi_id}</Text>
      <Button title="Copy UPI ID" secondary onPress={()=>{Clipboard.setString(details.upi_id);setMessage('UPI ID copied');}} /></>}
    {!!message && <Text style={styles.small}>{message}</Text>}
    {!!error && <Text style={styles.error}>{error}</Text>}
    <Button title="Record completed payment" disabled={busy} onPress={()=>run(async()=>{
      const units=parseMoney(amount);if(!Number.isSafeInteger(units)||units<=0||units>payment.amount)throw Error('Enter an amount within the outstanding balance.');
      await request(supabase.rpc('record_split_payment',{p_group:group.id,p_id:id,p_from:payment.from,p_to:payment.to,p_amount:units,p_account:bank}));onClose();
    })} />
  </Dialog>;
}

export function PendingSync({userId,onSynced}) {
  const [count,setCount]=useState(0);
  const [message,setMessage]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true,running=false;
    async function check(){
      if(running)return;
      running=true;
      try {
        const keys=await pendingExpenses(userId);
        if(active)setCount(keys.length);
        if(keys.length){await flushExpenses(userId);if(active){setCount((await pendingExpenses(userId)).length);setMessage('');onSynced?.();}}
      }catch(e){if(active)setMessage(e.message??'Waiting for a connection.');}
      finally{running=false;}
    }
    void check();const timer=setInterval(check,15000);
    return()=>{active=false;clearInterval(timer);};
  },[userId,revision,onSynced]);
  return count>0 ? <View style={styles.card}><Text style={styles.label}>{count} pending expense{count===1?'':'s'}</Text>
    {!!message&&<Text style={styles.small}>{message}</Text>}<Button title="Retry sync" secondary onPress={()=>setRevision(n=>n+1)}/></View> : null;
}

export function DeleteExpense({ entry, shared, onDelete, operation }) {
  const [confirm, setConfirm] = useState(false);
  const local = useSave();
  const { busy, error, run } = operation ?? local;
  if (!confirm) return <Button secondary disabled={busy} title="Delete expense" onPress={() => setConfirm(true)} />;
  return <View style={styles.card}>
    <Text style={styles.label}>Delete {entry.description} · {money(entry.amount_paise ?? entry.amount)}?</Text>
    <Text style={styles.body}>{shared ? 'Balances will update for everyone. Repayments and history will remain.' : 'This cannot be undone.'}</Text>
    {!operation && !!error && <Text style={styles.error}>{error}</Text>}
    <Button secondary disabled={busy} title="Cancel" onPress={() => setConfirm(false)} />
    <Button disabled={busy} title={busy ? 'Deleting…' : 'Confirm delete'} onPress={() => run(onDelete)} />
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

export function SplitHistory({ userId, groups, onClose }) {
  const [rows, setRows] = useState(() => userId ? [] : groups.flatMap(group =>
    (group.history ?? []).map(event => ({ ...event, groups: { name: group.name } })))
    .sort((a,b) => b.happened_at - a.happened_at));
  const [more, setMore] = useState(!!userId);
  const { busy, error, run } = useSave();
  function load() {
    return run(async () => {
      const page = await splitHistory(supabase, rows[rows.length - 1]?.id);
      setRows([...rows, ...page]);
      setMore(page.length === 30);
    });
  }
  useEffect(() => { if (userId) void load(); }, []);
  return <Dialog title="Split history" onClose={onClose}>
    {rows.map((event, index) => <View key={event.id ?? index} style={styles.card}>
      <Text style={styles.label}>{event.actor} {event.action} an expense · {event.groups?.name}</Text>
      <Text style={styles.small}>{new Date(event.happened_at).toLocaleString()}</Text>
      <Snapshot item={event.previous} label={event.current_entry ? 'Before · ' : ''} />
      <Snapshot item={event.current_entry} label={event.previous ? 'After · ' : ''} />
    </View>)}
    {!more && !rows.length && <Text style={styles.body}>New split expenses, edits and deletions will appear here.</Text>}
    {busy && <ActivityIndicator />}
    {!!error && <Text style={styles.error}>{error}</Text>}
    {more && !busy && <Button secondary title={error ? 'Retry' : 'Older changes'} onPress={load} />}
  </Dialog>;
}
