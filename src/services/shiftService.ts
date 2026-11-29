import { withStockUnits } from './stockUnitService';
import { getTodayRangeManila } from '@/lib/format';
import { queryClient } from '@/lib/queryClient';
import { supabase } from '@/lib/supabase';
import type {
  PendingShiftReconciliation,
  Shift,
  ShiftCloseBeginResult,
  ShiftCloseFinalizeProduct,
  ShiftClosePreview,
  ShiftCloseReportDetail,
  ShiftCloseReportProduct,
  ShiftCloseResult,
  ShiftRemittanceReport,
  ShiftSummary,
  ShiftWasteReport,
} from '@/types/models';

export async function getActiveShift(): Promise<Shift | null> {
  const { data, error } = await supabase
    .from('shifts')
    .select('*')
    .eq('status', 'open')
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function startCashierShift(): Promise<string> {
  const { data, error } = await supabase.rpc('start_cashier_shift');
  if (error) throw error;
  return data;
}

/** Same-day POS reopen after a completed remittance. Does not rewrite that remittance. */
export async function reopenCashierShift(reason: string): Promise<string> {
  const { data, error } = await supabase.rpc('reopen_cashier_shift', { p_reason: reason });
  if (error) throw error;
  return data;
}

function safeEndShiftMessage(message: unknown, credential: string): string | null {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  if (!text || text.length > 240) return null;
  if (credential && text.includes(credential)) return null;
  if (/bearer\s+\S|sb_secret|service_role|eyJ[A-Za-z0-9_-]{10,}/i.test(text)) return null;
  return text;
}

function endShiftStatusMessage(status: number): string {
  if (status === 401) return 'Your session expired. Sign in again.';
  if (status === 403) return 'Incorrect six-digit PIN.';
  if (status === 400) return 'Enter your current six-digit PIN.';
  if (status === 409) return 'Unable to start closing this shift. Refresh its status.';
  if (status === 429) return 'Too many attempts. Try again later.';
  if (status === 503) return 'Could not confirm End Shift. Refresh the shift status before retrying.';
  if (status > 0) return `End Shift was rejected (HTTP ${status}). Refresh the shift status.`;
  return 'Unable to confirm End Shift. Check your connection and shift status.';
}

/** Distinguishes a failed request, an HTTP rejection, and a function failure. Never includes the PIN or token. */
async function endShiftInvokeError(error: unknown, credential: string): Promise<Error> {
  const name = error instanceof Error ? error.name : '';
  if (name === 'FunctionsFetchError') {
    return new Error('Unable to reach End Shift. Check your connection and try again.');
  }
  if (name === 'FunctionsRelayError') {
    return new Error('End Shift could not be reached. Try again in a moment.');
  }
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : undefined;
  const response = context instanceof Response ? context : null;
  if (name === 'FunctionsHttpError' || response) {
    let bodyMessage: string | null = null;
    if (response) {
      try {
        const body = await response.clone().json() as { message?: unknown };
        bodyMessage = safeEndShiftMessage(body?.message, credential);
      } catch {
        bodyMessage = null;
      }
    }
    if (bodyMessage) return new Error(bodyMessage);
    return new Error(endShiftStatusMessage(response?.status ?? 0));
  }
  return new Error('Unable to confirm End Shift. Check your connection and shift status.');
}

async function readBeginCashierShiftClose(shiftId: string, credential: string): Promise<ShiftCloseBeginResult> {
  const {data,error} = await supabase.functions.invoke('confirm-end-shift',{body:{shiftId,credential}});
  if (error) throw await endShiftInvokeError(error, credential);
  return data as ShiftCloseBeginResult;
}

export async function finalizeCashierShiftReconciliation(
  shiftId: string,
  actualCash: string,
  products: ShiftCloseFinalizeProduct[] = [],
  actualGcash?: string,
  selection?: import('@/types/models').ShiftReturnSelection,
): Promise<ShiftCloseResult> {
  if (selection) {
    const { data, error } = await supabase.rpc('close_shift_with_returns', {
      p_shift_id: shiftId, p_actual_cash: actualCash, p_actual_gcash: actualGcash ?? null,
      p_return_ids: selection.productIds, p_waste: selection.waste,
    });
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase.rpc('finalize_cashier_shift_reconciliation', {
    p_shift_id: shiftId,
    p_actual_cash: actualCash,
    p_products: products,
    ...(actualGcash !== undefined ? { p_actual_gcash: actualGcash } : {}),
  });
  if (error) throw error;
  return data as ShiftCloseResult;
}

/** Legacy cash-only pending shifts (no PCS close baselines). Prefer finalize for inventory closes. */
export async function reconcileClosedShift(shiftId: string, actualCash: string): Promise<ShiftCloseResult> {
  const { data, error } = await supabase.rpc('reconcile_closed_shift', {
    p_shift_id: shiftId,
    p_actual_cash: actualCash,
    // Required on pre-Revision-7 production; optional default after 7C.
    p_waste: [],
  });
  if (error) throw error;
  return data as ShiftCloseResult;
}

async function readGetMyPendingShiftReconciliation(): Promise<PendingShiftReconciliation | null> {
  const { data, error } = await supabase.rpc('get_my_pending_shift_reconciliation');
  if (error) throw error;
  return data as PendingShiftReconciliation | null;
}

/**
 * UI hint only: cashier's own reconciled close for the Manila business day.
 * Uses authorized shifts + shift_reconciliations SELECT (existing RLS).
 * Does not call Owner/Main Manager remittance reports.
 * start_cashier_shift remains the final authority if this is stale/unavailable.
 */
export async function hasMyFinalizedCloseToday(branchId: string, cashierId: string): Promise<boolean | 'selected'> {
  if (!branchId || !cashierId) return false;
  try {
    const { start, end } = getTodayRangeManila();
    const { data: shifts, error: shiftError } = await supabase
      .from('shifts')
      .select('*')
      .eq('cashier_id', cashierId)
      .eq('branch_id', branchId)
      .eq('status', 'closed')
      .gte('ended_at', start)
      .lt('ended_at', end);
    if (shiftError) return false;
    if (shifts?.some(row => row.selected_return_close)) return 'selected';
    const shiftIds = (shifts ?? []).map((row) => row.id).filter(Boolean);
    if (shiftIds.length === 0) return false;

    const { data: recons, error: reconError } = await supabase
      .from('shift_reconciliations')
      .select('shift_id')
      .in('shift_id', shiftIds)
      .limit(1);
    if (reconError) return false;
    return (recons?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Confirm this exact shift after a lost response, including a shift closed before midnight. */
export async function hasSelectedReturnClose(shiftId: string): Promise<boolean> {
  const { data, error } = await supabase.from('shifts').select('selected_return_close').eq('id', shiftId).maybeSingle();
  return !error && Boolean(data?.selected_return_close);
}

export async function getShiftSummary(shiftId: string): Promise<ShiftSummary> {
  const { data, error } = await supabase.rpc('get_shift_summary', { p_shift_id: shiftId });
  if (error) throw error;
  return data as unknown as ShiftSummary;
}

export async function listShiftRemittances(
  branchId: string | null | undefined,
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  startDate?: string,
  endDate?: string,
): Promise<ShiftRemittanceReport> {
  const { data, error } = await supabase.rpc('report_branch_shift_remittances', {
    p_branch_id: branchId ?? null,
    p_range_type: rangeType,
    p_start_date: startDate ?? null,
    p_end_date: endDate ?? null,
  });
  if (error) throw error;
  return (data ?? { days: [] }) as ShiftRemittanceReport;
}

/**
 * Enrich waste RPC rows with quantified PCS using stable keys:
 * occurrence id when available, else unique (shift_id, product_id).
 * Never fabricate quantity for legacy null rows.
 */
async function enrichWasteReportQuantities(report: ShiftWasteReport): Promise<ShiftWasteReport> {
  const shiftIds = new Set<string>();
  for (const day of report.days ?? []) {
    for (const shift of day.shifts ?? []) {
      if (
        shift.shift_id &&
        shift.waste_status === 'waste_recorded' &&
        shift.occurrences.some((item) => !item.occurrence_id)
      ) {
        shiftIds.add(shift.shift_id);
      }
    }
  }
  if (shiftIds.size === 0) return report;

  const { data, error } = await supabase
    .from('shift_waste_occurrences')
    .select('id, shift_id, product_id, quantity, created_at')
    .in('shift_id', [...shiftIds]);
  if (error) throw error;

  const byShiftProduct = new Map<string, { id: string; quantity: number | null }>();
  for (const row of data ?? []) {
    byShiftProduct.set(`${row.shift_id}:${row.product_id}`, {
      id: row.id,
      quantity: row.quantity == null ? null : Number(row.quantity),
    });
  }

  return {
    days: (report.days ?? []).map((day) => ({
      ...day,
      shifts: day.shifts.map((shift) => ({
        ...shift,
        occurrences: shift.occurrences.map((item) => {
          if (item.occurrence_id) return item;
          const match = byShiftProduct.get(`${shift.shift_id}:${item.product_id}`);
          if (!match) return item;
          return {
            ...item,
            occurrence_id: match.id,
            quantity: match.quantity,
          };
        }),
      })),
    })),
  };
}

async function readListShiftWaste(
  branchId: string | null | undefined,
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  startDate?: string,
  endDate?: string,
): Promise<ShiftWasteReport> {
  const { data, error } = await supabase.rpc('report_branch_shift_waste', {
    p_branch_id: branchId ?? null,
    p_range_type: rangeType,
    p_start_date: startDate ?? null,
    p_end_date: endDate ?? null,
  });
  if (error) throw error;
  const report = (data ?? { days: [] }) as ShiftWasteReport;
  return enrichWasteReportQuantities(report);
}

function missingRemittanceDetailRpc(error: unknown): boolean {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? '');
  return code === 'PGRST202' || /could not find the function public\.get_shift_remittance_detail/i.test(message);
}

function cachedRemittanceRow(shiftId: string) {
  const cached = queryClient.getQueriesData<ShiftRemittanceReport>({ queryKey: ['reports', 'shift-remittances'] });
  for (const [, report] of cached) {
    for (const day of report?.days ?? []) {
      const found = day.shifts.find((row) => row.shift_id === shiftId);
      if (found) return found;
    }
  }
  return null;
}

function asDetail(value: ShiftCloseReportDetail): ShiftCloseReportDetail {
  return {
    ...value,
    inventory_reconciliation_required: Boolean(value.inventory_reconciliation_required),
    reconciliation_required: Boolean(value.reconciliation_required),
    expected_cash: Number(value.expected_cash),
    actual_cash: value.actual_cash == null ? null : Number(value.actual_cash),
    difference: value.difference == null ? null : Number(value.difference),
    products: (value.products ?? []).map((row) => ({
      ...row,
      opening_quantity: Number(row.opening_quantity),
      received_quantity: Number(row.received_quantity),
      outgoing_quantity: Number(row.outgoing_quantity),
      sold_quantity: Number(row.sold_quantity),
      waste_quantity: Number(row.waste_quantity),
      adjustment_quantity: Number(row.adjustment_quantity),
      expected_remaining: Number(row.expected_remaining),
      actual_remaining: Number(row.actual_remaining),
      discrepancy: Number(row.discrepancy),
      unsold_quantity: Number(row.unsold_quantity),
      carried_quantity: Number(row.carried_quantity),
      discrepancy_note: row.discrepancy_note ?? null,
    })),
  };
}

async function readGetShiftCloseReportDetail(shiftId: string): Promise<ShiftCloseReportDetail> {
  if (!shiftId) throw new Error('Shift id is required.');

  const direct = await supabase.rpc('get_shift_remittance_detail', { p_shift_id: shiftId });
  if (!direct.error && direct.data) return asDetail(direct.data as ShiftCloseReportDetail);
  if (direct.error && !missingRemittanceDetailRpc(direct.error)) throw direct.error;

  // The by-id function is not on the server yet. Use the row already loaded for the list,
  // then the full report. shifts SELECT is branch-scoped, so identity still comes from that report.
  const remittanceRow = cachedRemittanceRow(shiftId) ?? await (async () => {
    const remittance = await listShiftRemittances(null, 'all_time');
    for (const day of remittance.days ?? []) {
      const found = day.shifts.find((row) => row.shift_id === shiftId);
      if (found) return found;
    }
    return null;
  })();
  if (!remittanceRow) throw new Error('Shift remittance not found.');

  const [{ data: cashRow, error: cashError }, { data: products, error: productsError }, { data: shiftMeta }] =
    await Promise.all([
      supabase
        .from('shift_reconciliations')
        .select('expected_cash, actual_cash, difference, result, reconciled_at')
        .eq('shift_id', shiftId)
        .maybeSingle(),
      (async () => {
        const withNote = await supabase
          .from('shift_product_reconciliations')
          .select(
            'id, shift_id, product_id, product_name_snapshot, sku_snapshot, closing_stock_behavior, opening_quantity, received_quantity, outgoing_quantity, sold_quantity, waste_quantity, adjustment_quantity, expected_remaining, actual_remaining, discrepancy, unsold_quantity, carried_quantity, result, discrepancy_note, reconciled_at',
          )
          .eq('shift_id', shiftId)
          .order('product_name_snapshot');
        const missingNote =
          withNote.error
          && /discrepancy_note|column/i.test(`${withNote.error.message} ${withNote.error.details ?? ''}`);
        if (!missingNote) return withNote;
        const legacy = await supabase
          .from('shift_product_reconciliations')
          .select(
            'id, shift_id, product_id, product_name_snapshot, sku_snapshot, closing_stock_behavior, opening_quantity, received_quantity, outgoing_quantity, sold_quantity, waste_quantity, adjustment_quantity, expected_remaining, actual_remaining, discrepancy, unsold_quantity, carried_quantity, result, reconciled_at',
          )
          .eq('shift_id', shiftId)
          .order('product_name_snapshot');
        return {
          data: (legacy.data ?? []).map((row) => ({ ...row, discrepancy_note: null })),
          error: legacy.error,
        };
      })(),
      // Optional: owner/same-branch managers may read sales_cutoff_at; others get null.
      supabase
        .from('shifts')
        .select('sales_cutoff_at, inventory_reconciliation_required, reconciliation_required')
        .eq('id', shiftId)
        .maybeSingle(),
    ]);

  if (cashError) throw cashError;
  if (productsError) throw productsError;

  const productRows: ShiftCloseReportProduct[] = (products ?? []).map((row) => ({
    id: row.id,
    shift_id: row.shift_id,
    product_id: row.product_id,
    product_name_snapshot: row.product_name_snapshot,
    sku_snapshot: row.sku_snapshot,
    closing_stock_behavior: row.closing_stock_behavior,
    opening_quantity: Number(row.opening_quantity),
    received_quantity: Number(row.received_quantity),
    outgoing_quantity: Number(row.outgoing_quantity),
    sold_quantity: Number(row.sold_quantity),
    waste_quantity: Number(row.waste_quantity),
    adjustment_quantity: Number(row.adjustment_quantity),
    expected_remaining: Number(row.expected_remaining),
    actual_remaining: Number(row.actual_remaining),
    discrepancy: Number(row.discrepancy),
    unsold_quantity: Number(row.unsold_quantity),
    carried_quantity: Number(row.carried_quantity),
    result: row.result,
    discrepancy_note: row.discrepancy_note ?? null,
    reconciled_at: row.reconciled_at,
  }));

  const cashStatus: 'pending' | 'reconciled' =
    (cashRow != null || remittanceRow.status === 'reconciled') ? 'reconciled' : 'pending';
  const inventoryRequired =
    shiftMeta?.inventory_reconciliation_required ?? productRows.length > 0;

  return {
    shift_id: remittanceRow.shift_id,
    branch_id: remittanceRow.branch_id,
    branch_name: remittanceRow.branch_name,
    cashier_id: remittanceRow.cashier_id,
    cashier_name: remittanceRow.cashier_name,
    started_at: remittanceRow.started_at,
    ended_at: remittanceRow.ended_at,
    sales_cutoff_at: shiftMeta?.sales_cutoff_at ?? null,
    inventory_reconciliation_required: Boolean(inventoryRequired),
    reconciliation_required: Boolean(shiftMeta?.reconciliation_required ?? remittanceRow.status === 'pending'),
    cash_status: cashStatus,
    expected_gcash: remittanceRow.expected_gcash,
    actual_gcash: remittanceRow.actual_gcash,
    expected_cash: cashRow ? Number(cashRow.expected_cash) : Number(remittanceRow.expected_cash),
    actual_cash: cashRow
      ? Number(cashRow.actual_cash)
      : remittanceRow.actual_cash == null
        ? null
        : Number(remittanceRow.actual_cash),
    difference: cashRow
      ? Number(cashRow.difference)
      : remittanceRow.difference == null
        ? null
        : Number(remittanceRow.difference),
    cash_result: cashRow?.result ?? remittanceRow.result,
    reconciled_at: cashRow?.reconciled_at ?? remittanceRow.reconciled_at,
    products: productRows,
  };
}

export async function beginCashierShiftClose(...args: Parameters<typeof readBeginCashierShiftClose>) {
  return withStockUnits(await readBeginCashierShiftClose(...args));
}

export async function getMyPendingShiftReconciliation(...args: Parameters<typeof readGetMyPendingShiftReconciliation>) {
  return withStockUnits(await readGetMyPendingShiftReconciliation(...args));
}

export async function getShiftCloseReportDetail(...args: Parameters<typeof readGetShiftCloseReportDetail>) {
  return withStockUnits(await readGetShiftCloseReportDetail(...args));
}

export async function listShiftWaste(...args: Parameters<typeof readListShiftWaste>) {
  return withStockUnits(await readListShiftWaste(...args));
}

/** Completed sale totals by tender + pricing program for one shift (remittance detail breakdown). */
export async function listManagerShiftPayments(shiftId: string) {
  const { data, error } = await supabase.rpc('manager_shift_payments', { p_shift_id: shiftId });
  if (error) throw error;
  return (data ?? []) as import('@/features/sales/paymentMethods').ShiftPaymentRow[];
}
