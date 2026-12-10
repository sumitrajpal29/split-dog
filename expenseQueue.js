import AsyncStorage from '@react-native-async-storage/async-storage';
import { clientForAccount } from './supabaseClient';
import { savePersonalExpense, saveGroupExpense } from './ledgerStore';
import { parseMoney } from './ledger';

const prefix = owner => 'split-dog-pending-v1:' + owner + ':';
const flights = new Map();
export async function pendingExpenses(owner) {
  return (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix(owner)));
}

async function submit(owner, job) {
  const client = await clientForAccount(owner);
  const {entry,details,groupId,members,self}=job;
  if(job.mode==='Personal') {
    await savePersonalExpense(client,owner,{...entry,...details});
    return;
  }
  if(members) {
    const {error}=await client.rpc('create_quick_split',{p_group_id:groupId,p_expense_id:entry.id,p_self_member_id:self,
      p_members:members.map(m=>({id:m.id,display_name:m.name})),p_payer_id:entry.payer,p_description:entry.description,
      p_amount_paise:entry.amount,p_split_method:entry.mode.toLowerCase(),p_spent_on:entry.spentOn,
      p_shares:entry.shares.map(s=>({member_id:s.member,amount_paise:s.amount,
        percentage_basis_points:entry.mode==='Percent'?parseMoney(entry.values[s.member]):null}))});
    if(error)throw error;
  } else await saveGroupExpense(client,groupId,entry);
  if(Object.values(details).some(Boolean)) {
    const {error}=await client.from('shared_expense_notes').upsert({owner_id:owner,group_id:groupId,expense_id:entry.id,
      category:details.category,payment_medium:details.paymentMedium,mood:details.mood});
    if(error)throw error;
  }
  if(job.accountId) {
    const {error}=await client.from('split_funding').upsert({owner_id:owner,group_id:groupId,expense_id:entry.id,account_id:job.accountId},{ignoreDuplicates:true});
    if(error)throw error;
  }
}

export async function flushExpenses(owner) {
  if(flights.has(owner)) return flights.get(owner);
  const work=(async()=>{
    let firstError;
    for(const key of await pendingExpenses(owner)){
      const raw=await AsyncStorage.getItem(key);
      if(!raw)continue;
      try {
        await submit(owner,JSON.parse(raw));
        await AsyncStorage.removeItem(key);
      } catch (error) { firstError ??= error; }
    }
    if (firstError) throw firstError;
  })();
  flights.set(owner,work);
  try {await work;} finally {flights.delete(owner);}
}
export async function enqueueExpense(owner,job) {
  await AsyncStorage.setItem(prefix(owner)+job.entry.id,JSON.stringify(job));
  try {await flushExpenses(owner);} catch { /* Retain the write for the account sync control. */ }
}
