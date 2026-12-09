import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState } from 'react';

import { useAuth } from '@/features/auth/AuthProvider';
import { QuantityListScreen, type QuantityRow } from '@/features/stock/QuantityListScreen';
import { QuantityDoneScreen, QuantityReviewScreen, type ReviewLine } from '@/features/stock/QuantityReviewScreens';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { getErrorMessage, getInventoryErrorMessage } from '@/lib/errors';
import { makeIdempotencyKey } from '@/lib/format';
import { listCashierProductCategories } from '@/services/inventoryService';
import { createStockReturn, listReturnStock } from '@/services/returnService';
import { useReturnStore } from '@/stores/returnStore';
import type { ReturnRequest } from '@/types/returns';

function savedReturnRequest(request: { p_items?: ReturnRequest['p_items']; p_notes: string | null; p_idempotency_key: string } | undefined): ReturnRequest | null {
  if (!request?.p_items?.length) return null;
  return {
    p_items: request.p_items,
    p_notes: request.p_notes,
    p_idempotency_key: request.p_idempotency_key,
  };
}

type Entered = { stock_unit_code?: import('@/lib/stockUnits').StockUnitCode | null; product_id: string; name: string; sku: string; category: string | null | undefined; quantity: number; system: number };

/** What was counted against what the system says: nothing to explain when they agree. The list never lets more than the system has be entered (the database refuses it), so the count can only match or be short. */
function returnLine(entry: Entered): ReviewLine {
  const difference = entry.quantity - entry.system;
  return {
    id: entry.product_id,
    name: entry.name,
    sku: entry.sku, stock_unit_code: entry.stock_unit_code,
    category: entry.category,
    quantity: entry.quantity,
    caption: `System ${entry.system}`,
    flag: difference === 0 ? { label: 'Matches system', tone: 'success' } : difference < 0 ? { label: `${-difference} short`, tone: 'warning' } : null,
  };
}

export default function CreateReturnScreen() {
  const { profile } = useAuth();
  const user = profile?.id ?? '';
  const saved = useReturnStore((state) => state.byUser[user]);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['return-inventory', user, profile?.branch_id],
    queryFn: async () => {
      const [stock, categories] = await Promise.all([listReturnStock(), listCashierProductCategories()]);
      return stock.map((row) => ({ ...row, product_category: categories.get(row.product_id) ?? null }));
    },
  });
  const [notes, setNotes] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [submitted, setSubmitted] = useState<Entered[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const leftover = query.data ?? [];

  // the products with a quantity entered: whole pieces above zero, nothing else
  const entered: Entered[] = leftover.flatMap((row) => {
    const raw = (qty[row.product_id] ?? '').trim();
    const quantity = Number.parseInt(raw, 10);
    if (!raw || !Number.isInteger(quantity) || quantity <= 0) return [];
    return [
      {
        product_id: row.product_id,
        name: row.product_name,
        sku: row.product_sku, stock_unit_code: row.stock_unit_code,
        category: row.product_category,
        quantity,
        system: Number(row.quantity_on_hand),
      },
    ];
  });

  // A saved request (sent, result not known) stays in useReturnStore across app restarts, so leaving never loses it; only
  // quantities typed and not yet sent need the Discard question. A review goes back to the list first.
  const savedId = saved?.id;
  const savedPending = Boolean(saved?.request) && !savedId;
  const { allowLeave } = useLeaveGuard({
    review: { active: reviewing && !savedPending && !savedId, back: () => { setError(''); setReviewing(false); } },
    dirty: !savedId && !savedPending && (entered.length > 0 || notes.trim() !== ''),
    busy,
  });

  async function confirm() {
    if (lock.current || !user) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const lines = entered;
    const savedRequest = savedReturnRequest(saved?.request);
    if (!savedRequest && lines.length === 0) {
      setError('Enter a quantity for at least one product.');
      lock.current = false;
      setBusy(false);
      return;
    }
    const request = savedRequest ?? {
          p_items: lines.map(({ product_id, quantity }) => ({ product_id, quantity_returned: quantity })),
          p_notes: notes.trim() || null,
          p_idempotency_key: makeIdempotencyKey('return'),
        };
    try {
      useReturnStore.getState().save(user, { request });
      const id = await createStockReturn(request);
      if (!saved?.request) {
        setSubmitted(lines);
      }
      useReturnStore.getState().save(user, { request, id });
      await Promise.all(
        ['inventory', 'inventory-movements', 'stock-returns', 'return-inventory'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    } catch (failure) {
      const code =
        typeof failure === 'object' && failure && 'code' in failure ? String(failure.code) : '';
      const rejected = !savedRequest && !useReturnStore.getState().byUser[user]?.id
        && ['22023', '42501', '23514', 'P0001', '40P01', '40001', '55000', 'PGRST202'].includes(code);
      if (rejected) {
        useReturnStore.getState().clear(user);
        void query.refetch();
      }
      setError(rejected ? getInventoryErrorMessage(failure)
        : 'This saved return is still unverified. Retry it or contact support before creating another return.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const branchLine = `${profile?.branch?.name ?? 'Assigned branch'} → Main Branch`;

  if (saved?.id) {
    return (
      <QuantityDoneScreen
        title="Return submitted"
        subtitle={branchLine}
        heading="In transit to Main Branch"
        lines={submitted ? submitted.map(returnLine) : (savedReturnRequest(saved.request)?.p_items ?? []).map(item => ({
          id: item.product_id,
          name: leftover.find(row => row.product_id === item.product_id)?.product_name ?? 'Product',
          stock_unit_code: leftover.find(row => row.product_id === item.product_id)?.stock_unit_code,
          sku: leftover.find(row => row.product_id === item.product_id)?.product_sku ?? '',
          category: leftover.find(row => row.product_id === item.product_id)?.product_category ?? null,
          quantity: Number(item.quantity_returned),
        }))}
        quantityCaption="returned"
        doneLabel="Back to home"
        onDone={() => {
          // back to the dashboard that opened this screen (never a second dashboard on top of it)
          allowLeave();
          useReturnStore.getState().clear(user);
          router.dismissTo('/cashier/dashboard');
        }}
        // the header back finishes the same way, so the submitted return is not shown again next time
        onHeaderBack={() => {
          // back to the dashboard that opened this screen (never a second dashboard on top of it)
          allowLeave();
          useReturnStore.getState().clear(user);
          router.dismissTo('/cashier/dashboard');
        }}
      />
    );
  }

  // A request that was saved but never confirmed (the connection dropped): shown for review as it was saved, read-only, so the
  // retry can never send something different or deduct stock twice.
  const savedRequest = savedReturnRequest(saved?.request);
  if (reviewing || savedRequest) {
    const known = new Map(leftover.map((row) => [row.product_id, row]));
    const lines: ReviewLine[] = savedRequest
      ? savedRequest.p_items.map((item) => {
          const row = known.get(item.product_id);
          const quantity = Number(item.quantity_returned);
          return row
            ? returnLine({ product_id: row.product_id, name: row.product_name, sku: row.product_sku, stock_unit_code: row.stock_unit_code, category: row.product_category, quantity, system: Number(row.quantity_on_hand) })
            : { id: item.product_id, name: 'Product', sku: '', category: null, quantity };
        })
      : entered.map(returnLine);
    return (
      <QuantityReviewScreen
        title="Review return"
        subtitle={branchLine}
        lines={lines}
        quantityCaption="returning"
        notes={savedRequest ? savedRequest.p_notes ?? '' : notes}
        onNotesChange={setNotes}
        notesMaxLength={2000}
        notesLocked={Boolean(savedRequest)}
        formError={error || null}
        lockedNote={savedRequest ? 'Saved. Retry to check the result. Stock is never deducted twice.' : null}
        canEdit={!savedRequest}
        onBack={() => {
          setError('');
          setReviewing(false);
        }}
        onHeaderBack={savedRequest ? undefined : () => {
          setError('');
          setReviewing(false);
        }}
        confirmLabel={savedRequest ? 'Retry' : 'Confirm'}
        confirming={busy}
        onConfirm={() => void confirm()}
      />
    );
  }

  const rows: QuantityRow[] = leftover.map((row) => ({
    id: row.product_id,
    name: row.product_name,
    sku: row.product_sku, stock_unit_code: row.stock_unit_code,
    category: row.product_category,
    onHand: Number(row.quantity_on_hand),
  }));

  return (
    <QuantityListScreen
      title="Create return"
      subtitle={branchLine}
      rows={rows}
      loading={query.isLoading}
      loadError={query.error ? getErrorMessage(query.error) : null}
      onRetry={() => void query.refetch()}
      quantities={qty}
      onQuantityChange={(id, value) => setQty((current) => ({ ...current, [id]: value }))}
      showMax
      capAtOnHand
      emptyTitle="No leftover stock"
      emptyMessage="Only products still on hand at this branch appear here."
      formError={error || null}
      actionLabel="Review return"
      actionLoading={false}
      actionDisabled={entered.length === 0 || Boolean(query.error)}
      onAction={() => {
        setError('');
        setReviewing(true);
      }}
    />
  );
}
