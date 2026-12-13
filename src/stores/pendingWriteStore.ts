import 'expo-sqlite/localStorage/install';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { MainInventoryWasteRequest } from '@/services/stockCorrectionService';

/**
 * Stock writes whose result is not known yet (sent, but no answer: no connection, a timeout, the app was closed). Each is saved
 * BEFORE it is sent, with its exact payload and idempotency key, and kept across app restarts until the server answers. A retry
 * sends the saved request unchanged, and the server returns what it already did for that key, so the stock can never be moved
 * twice. Entries belong to one account at one branch: another person on the device, or the same person after a branch change,
 * never sees or retries them.
 */
export type SendStockPayload = {
  destinationBranchId: string;
  items: Array<{ product_id: string; quantity_sent: string }>;
  notes: string | null;
  idempotencyKey: string;
};

type Scope = { userId: string; branchId: string };

export type PendingSendStock = Scope & {
  kind: 'send-stock';
  payload: SendStockPayload;
  destinationName: string;
  savedAt: string;
};

export type PendingMainWaste = Scope & {
  kind: 'main-waste';
  request: MainInventoryWasteRequest;
  productName: string;
  savedAt: string;
};

/** One line of a local purchase, with what the screens show for it (the catalog may change before the result is known). */
export type LocalPurchaseLine = {
  product_id: string;
  quantity: string;
  name: string;
  sku: string;
  stock_unit_code?: import('@/lib/stockUnits').StockUnitCode | null;
  category: string | null | undefined;
};

export type PendingLocalPurchase = Scope & {
  kind: 'local-purchase';
  lines: LocalPurchaseLine[];
  notes: string | null;
  idempotencyKey: string;
  savedAt: string;
};

export type PendingOpeningStock = Scope & {
  kind: 'opening-stock';
  items: Array<{ product_id: string; quantity: string }>;
  notes: string | null;
  idempotencyKey: string;
};

export type PendingWrite = PendingOpeningStock | PendingSendStock | PendingMainWaste | PendingLocalPurchase;

/** One Send Stock and one Local purchase at a time per person and branch; Main waste is per product. */
export function pendingWriteKey(entry: Pick<PendingWrite, 'kind' | 'userId' | 'branchId'> & { productId?: string }): string {
  if (entry.kind === 'opening-stock') return `opening-stock:${entry.userId}:${entry.branchId}`;
  if (entry.kind === 'send-stock') return `send-stock:${entry.userId}:${entry.branchId}`;
  if (entry.kind === 'local-purchase') return `local-purchase:${entry.userId}:${entry.branchId}`;
  return `main-waste:${entry.userId}:${entry.branchId}:${entry.productId ?? ''}`;
}

function keyOf(entry: PendingWrite): string {
  return pendingWriteKey(entry.kind === 'main-waste' ? { ...entry, productId: entry.request.p_product_id } : entry);
}

interface PendingWriteState {
  entries: Record<string, PendingWrite>;
  save: (entry: PendingWrite) => void;
  clear: (key: string) => void;
}

export const usePendingWriteStore = create(
  persist<PendingWriteState>(
    (set) => ({
      entries: {},
      save: (entry) => set((state) => ({ entries: { ...state.entries, [keyOf(entry)]: entry } })),
      clear: (key) =>
        set((state) => {
          if (!(key in state.entries)) return state;
          const entries = { ...state.entries };
          delete entries[key];
          return { entries };
        }),
    }),
    { name: 'golden-ribbon-pending-stock-writes', storage: createJSONStorage(() => globalThis.localStorage) },
  ),
);

/** The unconfirmed Send Stock of this manager at this branch, if any. */
export function pendingSendStockFor(entries: Record<string, PendingWrite>, scope: Scope): PendingSendStock | null {
  const entry = entries[pendingWriteKey({ kind: 'send-stock', ...scope })];
  return entry?.kind === 'send-stock' && entry.userId === scope.userId && entry.branchId === scope.branchId ? entry : null;
}

/** The unconfirmed Local purchase of this cashier at this branch, if any. */
export function pendingLocalPurchaseFor(entries: Record<string, PendingWrite>, scope: Scope): PendingLocalPurchase | null {
  const entry = entries[pendingWriteKey({ kind: 'local-purchase', ...scope })];
  return entry?.kind === 'local-purchase' && entry.userId === scope.userId && entry.branchId === scope.branchId ? entry : null;
}

/** The unconfirmed Main waste records of this manager at this branch (one per product at most). */
export function pendingMainWastesFor(entries: Record<string, PendingWrite>, scope: Scope): PendingMainWaste[] {
  return Object.values(entries).filter(
    (entry): entry is PendingMainWaste =>
      entry.kind === 'main-waste' && entry.userId === scope.userId && entry.branchId === scope.branchId,
  );
}
