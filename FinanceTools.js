import { ExpenseDays } from './ExpenseDays';
import { PurchaseOptions } from './PersonalHistory';
import { personalRow } from './spending';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Clipboard, Text, View } from 'react-native';
import { supabase } from './supabaseClient';
import { parseMoney } from './ledger';
import { listPersonalExpenses, readMonthlyRecap, watchLedger } from './ledgerStore';
import { money, moneyId, today, Button, Chips, Dialog, Field, styles } from './ui';

async function rows(query) {
  const { data,error }=await query;
  if(error) throw error;
  return data;
}
function validDate(value) {
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10)===value;
}

export function FinanceTools({userId,accounts,onClose,initialTab = 'Budget',addIncome = false}) {
  const [purchase, setPurchase] = useState(null);
  const [tab,setTab]=useState(initialTab);
  const [asOf,setAsOf]=useState(today);
  const [date,setDate]=useState(today);
  const [data,setData]=useState(null);
  const [form,setForm]=useState(addIncome ? { action: 'Income' } : null);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [pages,setPages]=useState(1);
  const [bankAccounts, setBankAccounts] = useState(null);
  const [accountError, setAccountError] = useState('');
  const needsAccounts = accounts == null && (form?.action === 'Income' || form?.action === 'Update holding');
  useEffect(() => {
    if (!needsAccounts) return;
    let active = true;
    setAccountError('');
    rows(supabase.from('money_accounts').select('id,name,kind').eq('owner_id', userId).eq('kind', 'bank').order('name'))
      .then(result => { if (active) setBankAccounts(result); })
      .catch(issue => { if (active) setAccountError(issue.message || 'Could not load bank accounts.'); });
    return () => { active = false; };
  }, [userId, needsAccounts, revision]);
  useEffect(()=>{
    let alive=true,version=0;
    setData(null);
    async function refresh(){
      const ticket=++version;
      try{
        let result={};
        if(tab==='Budget') {
          result.recap=await readMonthlyRecap(supabase,asOf);
          result.income=await rows(supabase.from('income_entries').select('id,description,amount_paise,received_on').eq('owner_id',userId)
            .gte('received_on',asOf.slice(0,7)+'-01').lt('received_on',new Date(Date.UTC(+asOf.slice(0,4),+asOf.slice(5,7),1)).toISOString().slice(0,10))
            .order('received_on',{ascending:false}).limit(30));
        } else if(tab==='Net worth'){
          [result.worth,result.holdings]=await Promise.all([rows(supabase.rpc('my_net_worth',{p_day:asOf})),
            rows(supabase.from('holdings').select('id,name,kind').eq('owner_id',userId).order('name'))]);
        } else if(tab==='UPI'){
          result.profile=await rows(supabase.from('payment_profiles').select('upi_id,share_with_participants').eq('owner_id',userId).maybeSingle());
        } else {
          result.entries=[];let cursor=null;
          for(let i=0;i<pages;i++){const page=await listPersonalExpenses(supabase,userId,cursor);result.entries.push(...page.items);cursor=page.nextCursor;if(!cursor)break;}
          result.more=!!cursor;
        }
        if(alive&&ticket===version){setData(result);setError('');}
      }catch(e){if(alive&&ticket===version)setError(e.message);}
    }
    void refresh();const stop=watchLedger(supabase,{userId},refresh);
    return()=>{alive=false;stop();};
  },[userId,tab,asOf,revision,pages]);
  const closeForm = () => addIncome ? onClose() : setForm(null);
  const done = () => { closeForm(); setRevision(n => n + 1); };
  if (needsAccounts && !bankAccounts) return <Dialog title={form.action} onClose={closeForm}>
    {accountError ? <><Text accessibilityRole="alert" style={styles.error}>{accountError}</Text>
      <Button title="Retry" onPress={() => setRevision(n => n + 1)} /></> : <ActivityIndicator />}
  </Dialog>;
  if (purchase) return <PurchaseOptions userId={userId} row={purchase}
    onClose={() => { setPurchase(null); setRevision(n => n + 1); }} />;
  if(form)return <FinanceForm userId={userId} accounts={accounts ?? bankAccounts ?? []} form={form} date={asOf} onClose={closeForm} onSaved={done}/>;
  return <Dialog title="My finances" onClose={onClose}>
    <Chips choices={['Budget','History','Net worth','UPI'].map(id=>({id,label:id}))} selected={[tab]} onSelect={id=>{if(tab!==id){setData(null);setTab(id);}}}/>
    {['Budget','Net worth'].includes(tab)&&<><Field label={tab==='Budget'?'Month (enter any date)':'As of (YYYY-MM-DD)'} value={date} onChangeText={setDate}/>
      {date!==asOf&&<Button title="Show date" secondary onPress={()=>{if(validDate(date)){setAsOf(date);setError('');}else setError('Use YYYY-MM-DD.');}}/>}</>}
    {!!error&&<><Text style={styles.error}>{error}</Text><Button title="Retry" secondary onPress={()=>setRevision(n=>n+1)}/></>}
    {!data&&!error&&<ActivityIndicator/>}
    {data?.recap&&tab==='Budget'&&<>
      <Text style={styles.heading}>{money(Number(data.recap.closing_paise))} remaining</Text>
      <Text style={styles.body}>Opening {money(Number(data.recap.opening_paise))} · Income {money(Number(data.recap.income_paise))} · Spending {money(Number(data.recap.spending_paise))}</Text>
      <Button title="Add income" onPress={()=>setForm({action:'Income'})}/>
      <Button title="Adjust opening balance" secondary onPress={()=>setForm({action:'Opening',initial:data.recap.opening_paise})}/>
      {data.recap.categories.map(c=><Text key={c.category??'-'} style={styles.body}>{c.category??'Uncategorized'} · {money(Number(c.amount_paise))} · {c.split_count} splits</Text>)}
      {data.income.map(i=><Text key={i.id} style={styles.small}>{i.received_on} · {i.description} · {money(i.amount_paise)}</Text>)}
    </>}
    {data?.entries&&tab==='History'&&<>{!data.entries.length&&<Text style={styles.body}>No personal purchases yet.</Text>}
      <ExpenseDays rows={data.entries.map(personalRow)} onSpend={setPurchase} />
      {data.more&&<Button title="Older purchases" onPress={()=>setPages(n=>n+1)}/>}</>}
    {data?.worth&&tab==='Net worth'&&<>
      <Text style={styles.heading}>{money(data.worth.reduce((sum,r)=>sum+Number(r.value_paise),0))}</Text>
      <Text style={styles.small}>Tracked assets less liabilities on {asOf}</Text>
      {data.worth.map((r,i)=><Text key={i} style={styles.body}>{r.name} · {money(Number(r.value_paise))}{r.valued_on?' · valued '+r.valued_on:''}</Text>)}
      <Button title="Add investment, asset or liability" onPress={()=>setForm({action:'Holding'})}/>
      {data.holdings.map(h=><Button key={h.id} title={'Update '+h.name} secondary onPress={()=>setForm({action:'Update holding',holding:h})}/>)}
    </>}
    {tab==='UPI'&&data&&'profile' in data&&<>
      <Text selectable style={styles.body}>{data.profile?.upi_id??'Add a UPI ID to share payment details.'}</Text>
      {data.profile?.upi_id&&<Button secondary title="Copy my UPI ID" onPress={()=>Clipboard.setString(data.profile.upi_id)}/>}
      <Button title="Edit payment profile" onPress={()=>setForm({action:'UPI',profile:data.profile})}/>
    </>}
  </Dialog>;
}

function FinanceForm({userId,accounts,form,date,onClose,onSaved}) {
  const action=form.action;
  const [id]=useState(moneyId);
  const [name,setName]=useState(form.profile?.upi_id??'');
  const [amount,setAmount]=useState(form.initial!=null?(Number(form.initial)/100).toFixed(2):'');
  const [day,setDay]=useState(date);
  const [kind,setKind]=useState('investment');
  const [event,setEvent]=useState('valuation');
  const [bank,setBank]=useState(null);
  const [share,setShare]=useState(form.profile?.share_with_participants??false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const month=date.slice(0,7)+'-01';
  async function save(reset=false){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(action==='UPI'){
        if(!name.trim())await rows(supabase.from('payment_profiles').delete().eq('owner_id',userId));
        else await rows(supabase.from('payment_profiles').upsert({owner_id:userId,upi_id:name.trim(),share_with_participants:share}));
      }else if(reset){
        await rows(supabase.from('monthly_budget_overrides').delete().eq('owner_id',userId).eq('month_start',month));
      }else{
        const negative=action==='Opening'&&amount.trim().startsWith('-');
        const units=parseMoney(negative?amount.trim().slice(1):amount)*(negative?-1:1);
        if(!Number.isSafeInteger(units)||!validDate(day))throw Error('Enter a valid amount and date.');
        if(action==='Opening'){
          await rows(supabase.from('monthly_budget_overrides').upsert({owner_id:userId,month_start:month,opening_balance_paise:units}));
        }else if(action==='Income'){
          if(!units||!name.trim())throw Error('Enter the income source and a positive amount.');
          await rows(supabase.from('income_entries').upsert({id,description:name.trim(),amount_paise:units,received_on:day,account_id:bank},{ignoreDuplicates:true}));
        }else{
          if(event!=='valuation'&&(!bank||units<=0))throw Error('Choose a bank account and a positive amount.');
          if(action==='Holding'){
            if(!name.trim())throw Error('Enter a holding name.');
            await rows(supabase.from('holdings').upsert({id,name:name.trim(),kind},{ignoreDuplicates:true}));
          }
          await rows(supabase.from('holding_entries').upsert({id,holding_id:form.holding?.id??id,kind:event,
            posted_on:day,amount_paise:units,bank_id:event==='valuation'?null:bank},{ignoreDuplicates:true}));
        }
      }
      onSaved();
    }catch(e){setError(e.message??'Could not save.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title={form.holding?.name??action} onClose={()=>{if(!busy)onClose();}}>
    {['Income','Holding','UPI'].includes(action)&&<Field label={action==='UPI'?'UPI ID (clear to remove)':action==='Income'?'Income source':'Name'} value={name} onChangeText={setName}/>}
    {action==='UPI'?<Chips choices={[{id:false,label:'Private'},{id:true,label:'Share with split participants'}]} selected={[share]} onSelect={setShare}/>:<>
      {action==='Holding'&&<Chips choices={['investment','asset','liability'].map(id=>({id,label:id}))} selected={[kind]} onSelect={setKind}/>}
      {form.holding?.kind==='investment'&&<Chips choices={['valuation','contribution','withdrawal'].map(id=>({id,label:id}))} selected={[event]} onSelect={setEvent}/>}
      <Field label={['Holding','Update holding'].includes(action)&&event==='valuation'?'End-of-day value (₹)':'Amount (₹)'} numeric value={amount} onChangeText={setAmount}/>
      {action!=='Opening'&&<Field label="Date (YYYY-MM-DD)" value={day} onChangeText={setDay}/>}
      {(event!=='valuation'||action==='Income')&&<><Text style={styles.label}>Bank account</Text><Chips
        choices={[...(action==='Income'?[{id:null,label:'Untracked'}]:[]),...accounts.filter(a=>a.kind==='bank').map(a=>({id:a.id,label:a.name}))]}
        selected={[bank]} onSelect={setBank}/></>}
    </>}
    {!!error&&<Text style={styles.error}>{error}</Text>}
    <Button title="Save" disabled={busy} onPress={()=>save()}/>
    {action==='Opening'&&<Button secondary title="Restore automatic carryover" disabled={busy} onPress={()=>save(true)}/>}
  </Dialog>;
}
