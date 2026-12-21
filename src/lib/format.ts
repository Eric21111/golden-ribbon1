import {
  labelStockQuantity,
  unitsPerWhole,
  unitsToPortions,
  type StockUnitCode,
} from './stockUnits';
import {
  FRACTIONAL_STOCK_USES_ENABLED,
  isExactHalfStep,
  isValidPieceOpsQuantity,
} from './halfStepQuantity';
import type {
  CashReconciliationResult,
  ClosingStockBehavior,
  InventoryMode,
  InventoryMovementType,
  TransferStatus,
} from '@/types/models';
import type { ReturnStatus } from '@/types/returns';

const pesoLabel = new Intl.NumberFormat('en-PH', {
  style: 'currency', currency: 'PHP', minimumFractionDigits: 0, maximumFractionDigits: 0,
});

export function formatMoney(value: number): string {
  return pesoLabel.format(Math.trunc(value) || 0);
}

/** Selling price for display. Stock-only products never show ₱0 in place of a price. */
export function formatProductPrice(product: { selling_price: number | null; sell_in_pos?: boolean }): string {
  if (product.sell_in_pos === false || product.selling_price == null) return 'Stock only';
  return formatMoney(product.selling_price);
}

export const INVALID_QUANTITY_LABEL = 'Invalid quantity';
/** Fits 999999.999, matching parse_inventory_quantity. Do not use 6. */
export const KG_QUANTITY_MAX_LENGTH = 10;
/** Fits 999999.5 half-step piece quantities. */
export const PIECE_QUANTITY_MAX_LENGTH = 8;

/**
 * Width of a quantity box that grows with what is typed: it stays at `min` for short numbers and widens for longer ones, so up to
 * 6 digits (999999) are always fully visible instead of being cut off by a fixed width. `fontSize` is the box's own text size.
 */
export function quantityBoxWidth(
  text: string | null | undefined,
  { min, fontSize, fontScale = 1 }: { min: number; fontSize: number; fontScale?: number },
): number {
  const digits = Math.max(1, (text ?? '').length);
  // The box's text grows with the system font, but only up to QUANTITY_BOX_MAX_FONT_SCALE (the input is told so with
  // maxFontSizeMultiplier), so the box is sized for that and the number always fits.
  const scale = Math.min(Math.max(fontScale, 1), QUANTITY_BOX_MAX_FONT_SCALE);
  // a bold digit is about 0.66em wide; 8 leaves room for the two borders and a little air
  return Math.max(min, Math.ceil(digits * fontSize * scale * 0.66 + 8));
}

/** How far the system font scale may grow the text inside a quantity box. */
export const QUANTITY_BOX_MAX_FONT_SCALE = 1.3;

export function inventoryModeLabel(mode: InventoryMode | null | undefined): string {
  return mode === 'kg_meal' ? 'KG-delivered meal' : 'Piece-based stock';
}

/**
 * What happens to a product's remaining stock when a shift closes (products.closing_stock_behavior). Same words as the
 * shift reports ("Unsold at close", "Carried to next day"). Not the same thing as Keep Unsold Stock at Branch, which is
 * about returns to Main (is_non_returnable) and has its own label.
 */
export function closingStockBehaviorLabel(behavior: ClosingStockBehavior | null | undefined): string {
  if (behavior === 'record_as_unsold') return 'Unsold at close';
  return 'Carried to next day';
}

function formatPieceQuantity(quantity: number | string | null | undefined): string {
  if (quantity == null || quantity === '') return INVALID_QUANTITY_LABEL;
  const n = Number(quantity);
  // Exact half-steps (incl. integers): 24, "24", "24.000", 9.5 → label. Reject 24.3 / 24.51.
  if (!Number.isFinite(n) || n < 0 || !isExactHalfStep(n)) return INVALID_QUANTITY_LABEL;
  return `${Math.trunc(n)} pcs`;
}

/** Live on-hand at selling branches — piece_stock half-steps or portion units. */
export function formatSellingBranchOnHand(
  quantity: number | string,
  _mode?: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  return formatLiveStock(quantity, undefined, stockUnitCode);
}

/** Report/live on-hand — piece_stock half-steps (or KG mode dash when mode unknown elsewhere). */
export function formatReportLiveOnHand(
  quantity: number | string,
  mode?: InventoryMode | null | undefined,
  _isMainBranch?: boolean | null | undefined,
): string {
  if (mode != null && mode !== 'piece_stock' && mode !== 'kg_meal') return '—';
  return formatLiveStock(quantity);
}

export function formatInventoryQuantity(
  value: number | string | null | undefined,
  mode: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  if (mode === 'kg_meal') {
    if (value == null || value === '') return 'Unmeasured';
    const n = Number(value);
    if (!Number.isFinite(n)) return INVALID_QUANTITY_LABEL;
    return `${Math.trunc(n)} kg`;
  }
  if (unitsPerWhole(stockUnitCode)) {
    const n = Number(value);
    if (value == null || value === '' || !Number.isFinite(n) || !Number.isInteger(n)) {
      return INVALID_QUANTITY_LABEL;
    }
  }
  return labelStockQuantity(formatPieceQuantity(value), stockUnitCode);
}

/**
 * Live on-hand for staff: portion units show physical amounts (10 half-egg units → "5 eggs").
 * Audit/report paths that need stored unit counts use formatInventoryQuantity / labelStockQuantity.
 */
export function formatLiveStock(
  quantity: number | string,
  _mode?: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  const n = Number(quantity);
  const per = unitsPerWhole(stockUnitCode);
  // Portion codes stay integer internal units — never reinterpret 0.5 as a physical half-egg.
  if (per) {
    if (!Number.isFinite(n) || !Number.isInteger(n)) return INVALID_QUANTITY_LABEL;
    const physical = unitsToPortions(n, stockUnitCode);
    const singular = stockUnitCode === 'half_egg' ? 'egg' : 'serving';
    const plural = stockUnitCode === 'half_egg' ? 'eggs' : 'servings';
    return `${Math.trunc(physical)} ${Math.abs(Math.trunc(physical)) === 1 ? singular : plural}`;
  }
  return labelStockQuantity(formatPieceQuantity(quantity), stockUnitCode);
}

/** Null KG received weight is unmeasured. It is never shown as 0 kg. */
export function formatSnapshottedQuantity(
  quantity: number | string | null | undefined,
  mode: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  if (mode === 'kg_meal') {
    if (quantity == null || quantity === '') return 'Unmeasured';
    const n = Number(quantity);
    if (!Number.isFinite(n)) return INVALID_QUANTITY_LABEL;
    return `${Math.trunc(n)} kg`;
  }
  if (quantity == null || quantity === '') return labelStockQuantity(formatPieceQuantity(0), stockUnitCode);
  return labelStockQuantity(formatPieceQuantity(quantity), stockUnitCode);
}

export function formatTransferReceivedQuantity(
  status: TransferStatus,
  quantityReceived: number | string | null | undefined,
  mode: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  if (status === 'cancelled') return formatTransferStatus(status);
  if (status === 'draft' || status === 'pending_receipt') return 'Pending';
  if (status === 'received' || status === 'received_with_discrepancy') {
    if (isKgMeal(mode) && (quantityReceived == null || quantityReceived === '')) return 'Unmeasured';
    return formatSnapshottedQuantity(quantityReceived, mode, stockUnitCode);
  }
  return 'Pending';
}

export function formatTransferLineSummary(
  status: TransferStatus,
  quantitySent: number | string,
  quantityReceived: number | string | null | undefined,
  mode: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  return `Sent ${formatSnapshottedQuantity(quantitySent, mode, stockUnitCode)} · Received ${formatTransferReceivedQuantity(status, quantityReceived, mode, stockUnitCode)}`;
}

export function formatTransferDifference(
  status: TransferStatus,
  quantitySent: number | string,
  quantityReceived: number | string | null | undefined,
  mode: InventoryMode | null | undefined,
  stockUnitCode?: StockUnitCode | null,
): string {
  if (status === 'cancelled') return formatTransferStatus(status);
  if (status === 'draft' || status === 'pending_receipt') return 'Pending';
  if (status === 'received' || status === 'received_with_discrepancy') {
    if (isKgMeal(mode)) return 'Unmeasured';
    if (quantityReceived == null || quantityReceived === '') return 'Pending';
    const sent = Number(quantitySent);
    const received = Number(quantityReceived);
    if (!Number.isFinite(sent) || !Number.isFinite(received)) return INVALID_QUANTITY_LABEL;
    return formatSnapshottedQuantity(sent - received, mode, stockUnitCode);
  }
  return 'Pending';
}

export function isKgMeal(mode: InventoryMode | null | undefined): boolean {
  return mode === 'kg_meal';
}

/** Positive whole pcs; half-steps only when the client activation gate is on. */
const PIECE_QTY_INTEGER = /^[1-9]\d{0,5}$/;
const PIECE_QTY_HALF = /^(0\.5|[1-9]\d{0,5}(\.5)?)$/;
const KG_QTY = /^\d{1,6}(\.\d{1,3})?$/;

export function isValidPieceQuantity(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  if (!(FRACTIONAL_STOCK_USES_ENABLED ? PIECE_QTY_HALF : PIECE_QTY_INTEGER).test(text)) return false;
  return isValidPieceOpsQuantity(Number(text), {
    allowZero: false,
    fractionalOps: FRACTIONAL_STOCK_USES_ENABLED,
  });
}

/** Operational inputs: half-steps only when client gate is on. KG pattern remains for historical snapshot validation. */
export function isValidInventoryQuantity(raw: string, mode: InventoryMode | null | undefined): boolean {
  if (mode === 'kg_meal') {
    const text = raw.trim();
    if (!text || Number(text) <= 0) return false;
    return KG_QTY.test(text);
  }
  return isValidPieceQuantity(raw);
}

export function previewCashResult(expected: number, actualRaw: string): CashReconciliationResult | null {
  const text = actualRaw.trim();
  if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(text)) return null;
  const actual = Number(text);
  if (!Number.isFinite(actual) || actual > 9999999999.99) return null;
  const difference = Math.round((expected - actual) * 100) / 100;
  if (difference === 0) return 'exact';
  if (difference > 0) return 'shortage';
  return 'excess';
}

/** Catalog RPC prices must be plain decimal text with at most two places. */
export function formatCatalogPrice(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0.00';
  return (Math.round(value * 100) / 100).toFixed(2);
}

/** First letter of first and last name, e.g. "Alshaik Reyes" → "AR". Falls back to the first 1-2 letters for a single-word name. */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0] + parts[parts.length - 1]![0]).toUpperCase();
}

const MANILA_TIME_ZONE = 'Asia/Manila';

function formatInManila(value: string | null, options: Intl.DateTimeFormatOptions, empty: string): string {
  if (!value) return empty;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return empty;
  return new Intl.DateTimeFormat('en-PH', { ...options, timeZone: MANILA_TIME_ZONE }).format(date);
}

/** Timestamp in Asia/Manila. Date-only business dates use formatManilaDate instead. */
export function formatDate(value: string | null): string {
  return formatInManila(value, { dateStyle: 'medium', timeStyle: 'short' }, 'Pending');
}

/** YYYY-MM-DD business date, formatted in UTC so the calendar day does not follow the device zone. */
export function formatManilaDate(dateStr: string): string {
  const parts = dateStr.trim().split('-');
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts.map(Number);
  if (!y || !m || !d) return dateStr;
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

/** Compact Asia/Manila date + time for tight list-row meta text — drops the year to avoid wrapping next to a badge. */
export function formatDateShort(value: string | null): string {
  return formatInManila(value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'Pending');
}

/** Clock time in Asia/Manila, without a calendar date. */
export function formatManilaClock(value: string | null): string {
  return formatInManila(value, { hour: 'numeric', minute: '2-digit' }, '—');
}

export function formatTransferStatus(status: TransferStatus): string {
  return {
    draft: 'Draft',
    pending_receipt: 'Pending Receipt',
    received: 'Received',
    received_with_discrepancy: 'Received With Discrepancy',
    cancelled: 'Cancelled',
  }[status];
}

export function formatReturnStatus(status: ReturnStatus): string {
  return {
    draft: 'Draft',
    in_transit: 'In Transit',
    received: 'Received',
    received_with_discrepancy: 'Received With Discrepancy',
    cancelled: 'Cancelled',
  }[status];
}

export function formatMovementType(type: InventoryMovementType): string {
  return {
    opening_stock: 'Opening stock',
    transfer_out: 'Sent transfer',
    transfer_in: 'Received transfer',
    adjustment: 'Adjustment',
    sale: 'Sale',
    return_out: 'Returned leftover',
    return_in: 'Return received',
    waste: 'Waste',
    unsold: 'Unsold at close',
  }[type];
}

export function makeIdempotencyKey(scope: string): string {
  return `${scope}-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Converts a YYYY-MM-DD date string to start of day in Asia/Manila (UTC+8).
 * Example: '2026-09-01' -> '2026-09-01T00:00:00+08:00'
 */
export function toStartOfDayManila(dateStr: string): string | undefined {
  const trimmed = dateStr.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split('-');
  if (parts.length !== 3) return undefined;
  const [y, m, d] = parts.map(Number);
  if (!y || !m || !d || isNaN(y) || isNaN(m) || isNaN(d)) return undefined;
  return `${trimmed}T00:00:00+08:00`;
}

/**
 * Converts a YYYY-MM-DD date string to the start of the following day in Asia/Manila (UTC+8)
 * for half-open [start, end) interval filtering.
 * Example: '2026-09-06' -> '2026-09-07T00:00:00+08:00'
 */
export function toNextDayStartManila(dateStr: string): string | undefined {
  const trimmed = dateStr.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split('-');
  if (parts.length !== 3) return undefined;
  const [y, m, d] = parts.map(Number);
  if (!y || !m || !d || isNaN(y) || isNaN(m) || isNaN(d)) return undefined;
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const yy = next.getUTCFullYear();
  const mm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(next.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}T00:00:00+08:00`;
}

/** Custom reports must not run until both exclusive-end bounds exist. Today / All Time always run. */
export function isReportRangeReady(
  rangeType: 'today' | 'custom' | 'all_time',
  startDate?: string,
  endDate?: string
): boolean {
  if (rangeType !== 'custom') return true;
  return Boolean(startDate && endDate);
}

/** Today's calendar date in Asia/Manila (UTC+8), as Y/M/D — no timezone database needed since PH has no DST. */
function manilaTodayParts(): { y: number; m: number; d: number } {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth() + 1, d: shifted.getUTCDate() };
}

function dateString(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * "This week so far" in Asia/Manila: from the most recent Monday 00:00 through the end of
 * today (mirrors how "Today" already runs through end-of-day rather than the exact instant).
 */
export function getThisWeekRangeManila(): { start: string; end: string } {
  const { y, m, d } = manilaTodayParts();
  const today = new Date(Date.UTC(y, m - 1, d));
  const daysSinceMonday = (today.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(y, m - 1, d - daysSinceMonday));
  const start = toStartOfDayManila(dateString(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate()))!;
  const end = toNextDayStartManila(dateString(y, m, d))!;
  return { start, end };
}

/** Today's calendar day in Asia/Manila: 00:00 through the start of tomorrow. */
export function getTodayRangeManila(): { start: string; end: string } {
  const { y, m, d } = manilaTodayParts();
  return {
    start: toStartOfDayManila(dateString(y, m, d))!,
    end: toNextDayStartManila(dateString(y, m, d))!,
  };
}

/** "This month so far" in Asia/Manila: from the 1st 00:00 through the end of today. */
export function getThisMonthRangeManila(): { start: string; end: string } {
  const { y, m, d } = manilaTodayParts();
  const start = toStartOfDayManila(dateString(y, m, 1))!;
  const end = toNextDayStartManila(dateString(y, m, d))!;
  return { start, end };
}

