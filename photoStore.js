// Guest JPEGs live outside the ledger and its history snapshots.
import { createStore, del, get, set } from 'idb-keyval';

const store = createStore('split-dog-photos', 'receipts');
export const readPhoto = id => get(id, store);
export const writePhoto = (id, jpeg) => set(id, jpeg, store);
export const removePhoto = id => del(id, store);
