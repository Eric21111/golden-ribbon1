import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';

import { useAuth } from '@/features/auth/AuthProvider';
import { CreateDrinkPurchase } from '@/features/stock/CreateDrinkPurchase';
import { QuantityDoneModal } from '@/features/stock/QuantityDoneModal';
import { QuantityListScreen, type QuantityRow } from '@/features/stock/QuantityListScreen';
import { QuantityReviewScreen, type ReviewLine } from '@/features/stock/QuantityReviewScreens';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { getInventoryErrorMessage, isUncertainWriteError } from '@/lib/errors';
import { makeIdempotencyKey } from '@/lib/format';
import {
  listCashierLocalPurchaseCatalog,
  recordBranchLocalPurchase,
} from '@/services/inventoryService';
import {
  pendingLocalPurchaseFor,
  pendingWriteKey,
  usePendingWriteStore,
  type PendingLocalPurchase,
} from '@/stores/pendingWriteStore';

type QtyMap = Record<string, string>;

export const LOCAL_PURCHASE_UNCONFIRMED_MESSAGE =
  "Couldn't confirm the purchase. Check your connection and tap Retry. Stock is never added twice.";
const LOCAL_PURCHASE_SAVED_NOTE = 'Saved on this device. Retry to check the result. Stock is never added twice.';

/** The lines of a saved purchase, as the review and the result show them. */
function purchaseLines(entry: PendingLocalPurchase): ReviewLine[] {
  return entry.lines.map((line) => ({
    id: line.product_id,
    name: line.name,
    sku: line.sku,
    stock_unit_code: line.stock_unit_code,
    category: line.category,
    quantity: Number(line.quantity),
  }));
}

export default function LocalPurchaseScreen() {
  const { profile } = useAuth();
  const client = useQueryClient();
  const userId = profile?.id ?? '';
  const branchId = profile?.branch_id ?? '';
  // A purchase that was sent but never answered (no connection, the app closed): kept on this device for this cashier at this
  // branch, and only ever re-sent unchanged with its own key.
  const pending = usePendingWriteStore((state) => pendingLocalPurchaseFor(state.entries, { userId, branchId }));
  const [qty, setQty] = useState<QtyMap>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [creating, setCreating] = useState(false);
  // what the server confirmed: exactly the request it answered for (its lines can no longer change once it is sent)
  const [recorded, setRecorded] = useState<PendingLocalPurchase | null>(null);
  const [sending, setSending] = useState(false);
  const sendLock = useRef(false);

  const catalog = useQuery({
    queryKey: ['local-purchase-catalog', profile?.branch_id],
    queryFn: listCashierLocalPurchaseCatalog,
  });

  // the products with a quantity entered, as the lines of the review and of the request
  const lines = useMemo(() => {
    const rows = catalog.data ?? [];
    return rows.flatMap((row) => {
      const raw = (qty[row.product_id] ?? '').trim();
      if (!raw || raw === '0') return [];
      return [{ product_id: row.product_id, name: row.product_name, sku: row.product_sku, stock_unit_code: row.stock_unit_code, category: row.product_category, onHand: row.quantity_on_hand, quantity: raw }];
    });
  }, [catalog.data, qty]);

  const reviewLines: ReviewLine[] = lines.map((line) => ({
    id: line.product_id,
    name: line.name,
    sku: line.sku, stock_unit_code: line.stock_unit_code,
    category: line.category,
    quantity: Number(line.quantity),
    caption: `On hand ${line.onHand}`,
  }));

  // Saved BEFORE it is sent. Confirmed: cleared, and the result shows what was sent. Refused (a definite answer): cleared, and the
  // lines go back into the review to fix. No answer: kept, read-only, and only Retry (same key, same lines) is offered.
  const send = async (entry: PendingLocalPurchase) => {
    if (sendLock.current) return;
    sendLock.current = true;
    setSending(true);
    setError('');
    const store = usePendingWriteStore.getState();
    const key = pendingWriteKey(entry);
    store.save(entry);
    try {
      await recordBranchLocalPurchase(
        entry.lines.map(({ product_id, quantity }) => ({ product_id, quantity })),
        entry.notes,
        entry.idempotencyKey,
      );
      store.clear(key);
      setQty({});
      setNotes('');
      setReviewing(false);
      setRecorded(entry);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['local-purchase-catalog'] }),
        client.invalidateQueries({ queryKey: ['inventory'] }),
        client.invalidateQueries({ queryKey: ['cashier-pos-inventory'] }),
        client.invalidateQueries({ queryKey: ['cashier-day-stock'] }),
        client.invalidateQueries({ queryKey: ['products'] }),
      ]);
    } catch (failure) {
      if (isUncertainWriteError(failure)) {
        setError(LOCAL_PURCHASE_UNCONFIRMED_MESSAGE);
      } else {
        store.clear(key);
        setQty(Object.fromEntries(entry.lines.map((line) => [line.product_id, line.quantity])));
        setNotes(entry.notes ?? '');
        setReviewing(true);
        setError(getInventoryErrorMessage(failure));
      }
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  };

  const confirmNew = () => {
    if (lines.length === 0 || sendLock.current || !userId || !branchId) return;
    void send({
      kind: 'local-purchase',
      userId,
      branchId,
      lines: lines.map(({ product_id, quantity, name, sku, stock_unit_code, category }) => ({
        product_id,
        quantity,
        name,
        sku,
        stock_unit_code,
        category,
      })),
      notes: notes.trim() || null,
      idempotencyKey: makeIdempotencyKey('local-purchase'),
      savedAt: new Date().toISOString(),
    });
  };

  const branchName = profile?.branch?.name ?? 'Branch';

  // Header back / Android back: a review goes back to the list, typed quantities are not lost without asking. A saved purchase
  // stays on this device, so leaving it loses nothing. Create Drink has its own steps and recovery journal.
  const { allowLeave } = useLeaveGuard({
    review: {
      active: !pending && (reviewing || creating),
      back: () => {
        if (creating) setCreating(false);
        else {
          setError('');
          setReviewing(false);
        }
      },
    },
    dirty: !pending && !recorded && (lines.length > 0 || notes.trim() !== ''),
    busy: sending,
  });

  if (creating) {
    return <CreateDrinkPurchase onClose={() => setCreating(false)} onFinished={() => setCreating(false)} />;
  }

  // Sent, result not known: shown as it was saved, read-only, so a retry can never send something different.
  if (pending) {
    return (
      <QuantityReviewScreen
        title="Review purchase"
        subtitle={branchName}
        lines={purchaseLines(pending)}
        quantityCaption="adding"
        notes={pending.notes ?? ''}
        onNotesChange={() => undefined}
        notesMaxLength={1000}
        notesLocked
        formError={error || null}
        lockedNote={LOCAL_PURCHASE_SAVED_NOTE}
        canEdit={false}
        confirmLabel="Retry"
        confirming={sending}
        onBack={() => undefined}
        onConfirm={() => void send(pending)}
      />
    );
  }

  if (reviewing) {
    return (
      <QuantityReviewScreen
        title="Review purchase"
        subtitle={branchName}
        lines={reviewLines}
        quantityCaption="adding"
        notes={notes}
        onNotesChange={setNotes}
        notesMaxLength={1000}
        formError={error || null}
        onBack={() => {
          setError('');
          setReviewing(false);
        }}
        onHeaderBack={() => {
          setError('');
          setReviewing(false);
        }}
        confirming={sending}
        onConfirm={confirmNew}
      />
    );
  }

  const rows: QuantityRow[] = (catalog.data ?? []).map((row) => ({
    id: row.product_id,
    name: row.product_name,
    sku: row.product_sku, stock_unit_code: row.stock_unit_code,
    category: row.product_category,
    onHand: row.quantity_on_hand,
  }));

  return (
    <>
      <QuantityListScreen
        title="Local purchase"
        subtitle={branchName}
        rows={rows}
        loading={catalog.isLoading}
        loadError={catalog.error ? getInventoryErrorMessage(catalog.error) : null}
        onRetry={() => void catalog.refetch()}
        quantities={qty}
        onQuantityChange={(id, value) => setQty((current) => ({ ...current, [id]: value }))}
        emptyTitle="No drinks to purchase"
        emptyMessage="Only drinks enabled at this branch are listed. Keep Unsold Stock at Branch must already be on, or use Create Drink Product."
        headerAction={{ label: 'New drink', onPress: () => { setError(''); setCreating(true); } }}
        formError={null}
        actionLabel="Review purchase"
        actionLoading={false}
        actionDisabled={lines.length === 0}
        onAction={() => {
          setError('');
          setReviewing(true);
        }}
      />
      <QuantityDoneModal
        visible={recorded != null}
        title="Purchase recorded"
        heading={`Added to ${branchName} stock. Main stock is unchanged.`}
        lines={recorded ? purchaseLines(recorded) : []}
        quantityCaption="added"
        notes={recorded?.notes ?? null}
        onDone={() => {
          // back to the dashboard that opened this screen (never a second dashboard on top of it)
          allowLeave();
          setRecorded(null);
          router.dismissTo('/cashier/dashboard');
        }}
      />
    </>
  );
}
