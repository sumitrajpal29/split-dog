import { syncPhotoAfterSave } from './spendPhotos';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clientForAccount } from './supabaseClient';
import { savePersonalExpense, saveGroupExpense } from './ledgerStore';
import { parseMoney } from './ledger';
import { expenseReceipt } from './expenseUndo';

const prefix = owner => 'split-dog-pending-v1:' + owner + ':';
const flights = new Map();
const listeners = new Set();
export function watchPendingExpenses(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function pendingExpenses(owner) {
  return (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix(owner)));
}

async function submit(client, owner, job) {
  const {entry,details,groupId,members,self}=job;
  if(job.mode==='Personal') {
    return savePersonalExpense(client,owner,{...entry,...details});
  }
  let saved;
  if(members) {
    const {data,error}=await client.rpc(members.some(m => m.personId) ? 'create_direct_split' : 'create_quick_split',{p_group_id:groupId,p_expense_id:entry.id,p_self_member_id:self,
      p_members:members.map(m=>({id:m.id,display_name:m.name,person_id:m.personId})),p_payer_id:entry.payer,p_description:entry.description,
      p_amount_paise:entry.amount,p_split_method:entry.mode.toLowerCase(),p_spent_on:entry.spentOn,
      p_shares:entry.shares.map(s=>({member_id:s.member,amount_paise:s.amount,
        percentage_basis_points:entry.mode==='Percent'?parseMoney(entry.values[s.member]):null}))});
    if(error)throw error;
    saved = data;
  } else saved = await saveGroupExpense(client,groupId,entry);
  if(Object.values(details).some(Boolean)) {
    const {error}=await client.from('shared_expense_notes').upsert({owner_id:owner,group_id:groupId,expense_id:entry.id,
      category:details.category,payment_medium:details.paymentMedium,mood:details.mood});
    if(error)throw error;
  }
  if(job.accountId) {
    const {error}=await client.from('split_funding').upsert({owner_id:owner,group_id:groupId,expense_id:entry.id,account_id:job.accountId},{ignoreDuplicates:true});
    if(error)throw error;
  }
  return saved;
}

async function drain(owner) {
  let firstError;
  const receipts = new Map();
  for (const key of await pendingExpenses(owner)) {
    try {
      const raw = await AsyncStorage.getItem(key);
      if (!raw) continue;
      const job = JSON.parse(raw);
      const client = await clientForAccount(owner);
      const saved = await syncPhotoAfterSave(client, job, () => submit(client, owner, job),
        pending => AsyncStorage.setItem(key, JSON.stringify(pending)));
      await AsyncStorage.removeItem(key);
      receipts.set(key, saved);
    } catch (error) { firstError ??= error; }
  }
  return { receipts, firstError };
}

async function flush(owner) {
  if (flights.has(owner)) return flights.get(owner);
  // Serialize tabs too, so an in-flight duplicate cannot reinstate an undone row.
  const work = globalThis.navigator?.locks
    ? navigator.locks.request(prefix(owner), () => drain(owner))
    : drain(owner);
  flights.set(owner, work);
  try { return await work; } finally { flights.delete(owner); }
}

export async function flushExpenses(owner) {
  const { firstError } = await flush(owner);
  if (firstError) throw firstError;
}

export async function enqueueExpense(owner, job) {
  const key = prefix(owner) + job.entry.id;
  await AsyncStorage.setItem(key, JSON.stringify(job));
  let saved;
  try {
    const { receipts } = await flush(owner);
    saved = receipts.get(key);
  } catch { /* Retain the write for the account sync control. */ }
  for (const listener of listeners) listener(owner);
  return expenseReceipt(owner, job, saved, () => AsyncStorage.getItem(key), clientForAccount);
}
