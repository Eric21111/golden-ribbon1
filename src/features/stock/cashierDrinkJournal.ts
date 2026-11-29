import 'expo-sqlite/localStorage/install';

import type { CashierDrinkPayload } from '@/features/stock/cashierDrinkPurchase';

export type CashierDrinkJournal = CashierDrinkPayload & {
  key: string;
  done: boolean;
};

const prefix = 'golden-ribbon-cashier-drink-v1:';

function storageKey(userId: string, branchId: string): string {
  return `${prefix}${userId}:${branchId}`;
}

function journalFrom(value: unknown): CashierDrinkJournal | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<CashierDrinkJournal>;
  if (typeof row.key !== 'string' || row.key.length < 16 || row.key.length > 100) return null;
  if (typeof row.name !== 'string' || typeof row.sellingPrice !== 'string' || typeof row.quantity !== 'string') return null;
  if (typeof row.done !== 'boolean') return null;
  return {
    key: row.key,
    name: row.name,
    sellingPrice: row.sellingPrice,
    quantity: row.quantity,
    done: row.done,
  };
}

/** The saved request for this cashier at this branch. Another cashier or branch cannot read it. */
export function readCashierDrinkJournal(userId: string | null, branchId: string | null): CashierDrinkJournal | null | 'unreadable' {
  if (!userId || !branchId) return null;
  try {
    const raw = globalThis.localStorage.getItem(storageKey(userId, branchId));
    if (raw === null) return null;
    const parsed = journalFrom(JSON.parse(raw));
    return parsed ?? 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** Persist before the request is sent. False means nothing was saved and the caller must not send. */
export function writeCashierDrinkJournal(userId: string | null, branchId: string | null, journal: CashierDrinkJournal): boolean {
  if (!userId || !branchId) return false;
  try {
    globalThis.localStorage.setItem(storageKey(userId, branchId), JSON.stringify(journal));
    return true;
  } catch {
    return false;
  }
}

export function clearCashierDrinkJournal(userId: string | null, branchId: string | null): boolean {
  if (!userId || !branchId) return false;
  try {
    globalThis.localStorage.removeItem(storageKey(userId, branchId));
    return true;
  } catch {
    return false;
  }
}
