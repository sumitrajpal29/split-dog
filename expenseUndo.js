import { UserError } from './errors.js';
import { deleteGroupExpense, deletePersonalExpense } from './ledgerStore.js';

// A queued or partially written expense may be retried later. Only a receipt from
// this save, after the ledger write was checkpointed, is safe to undo. Never fetch
// the latest version to delete it, as another member may have since edited it.
export function expenseReceipt(owner, job, result, isPending, clientForAccount) {
  const { entry, groupId, mode } = job;
  const row = Array.isArray(result) ? result[0] : result;
  const notice = { id: entry.id, description: entry.description, amount: entry.amount, pending: !row };
  if (!row?.updated_at || row.id !== entry.id || (mode === 'Split' && row.group_id !== groupId)) return notice;

  const original = { id: entry.id, updated_at: row.updated_at };
  return {
    ...notice,
    async undo() {
      if (await isPending()) throw new UserError('Sync is still pending. Check the expense after it syncs.');
      const client = await clientForAccount(owner);
      if (mode === 'Split') await deleteGroupExpense(client, groupId, original);
      else await deletePersonalExpense(client, owner, original);
    },
  };
}
