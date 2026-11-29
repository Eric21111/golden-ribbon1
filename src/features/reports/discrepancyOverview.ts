import { isExactHalfStep } from '@/lib/halfStepQuantity';
import { unitsPerWhole, type StockUnitCode } from '@/lib/stockUnits';
import {
  formatEraStockQuantity,
  formatPhysicalPortion,
  physicalEggAmount,
  stockQuantityEra,
} from '@/lib/stockUnitEra';
import type { Branch, ReturnDiscrepancyReportItem, TransferDiscrepancyReportItem } from '@/types/models';

export type DiscrepancyQuantityEra = {
  cutoverAt?: string | null;
  /** False while the egg cutover timestamp is still loading or failed. */
  cutoverKnown: boolean;
};

export type DiscrepancyUnitRow = {
  difference: number;
  status?: string | null;
  branch_id: string;
  branch_name: string;
  created_at?: string | null;
  /** Current product unit attached by the report reader. Null is legacy pieces. */
  stock_unit_code?: StockUnitCode | null;
};

export type IssueBranchRow = {
  branchId: string;
  branchName: string;
  isMain: boolean;
  isActive: boolean;
  /** Combined transfer and return quantity, split by measurement unit. `0` when there is none. */
  quantityLabel: string;
  transferRecords: number;
  returnRecords: number;
  openCount: number;
  resolvedCount: number;
};

export type IssueCompanyTotals = {
  totalUnits: string;
  transferUnits: string;
  returnUnits: string;
  openCount: number;
  resolvedCount: number;
  recordCount: number;
};

type UnitAmounts = Record<string, number>;

const MEASURE_ORDER = ['pcs', 'eggs', 'unresolved_eggs', 'servings', 'invalid'];

type QuantitySource = {
  difference: number;
  stock_unit_code?: StockUnitCode | null;
  created_at?: string | null;
};

/** Display amount for one stored discrepancy, using the same era rules as the row label. */
function measureStored(
  stored: number,
  code: StockUnitCode | null | undefined,
  createdAt: string | null | undefined,
  era: DiscrepancyQuantityEra | undefined,
): { key: string; amount: number } | 'invalid' {
  if (!Number.isFinite(stored) || stored <= 0) return 'invalid';
  const cutoverKnown = era?.cutoverKnown ?? false;
  const occurredAt = createdAt ?? null;
  const cutoverAt = era?.cutoverAt ?? null;

  if (code === 'half_egg') {
    if (!Number.isInteger(stored)) return 'invalid';
    // Loading or a failed cutover request is not the same as a successful "no cutover" response.
    // Historical eggs and current half-egg units cannot be added until that timestamp is known.
    if (!cutoverKnown) return { key: 'unresolved_eggs', amount: 1 };
    const quantityEra = stockQuantityEra(code, occurredAt, cutoverAt);
    if (quantityEra === 'pre_cutover') {
      return { key: 'eggs', amount: physicalEggAmount(stored, 'pre_cutover', code) };
    }
    const displayEra = quantityEra === 'live' ? 'live' : 'post_cutover';
    return { key: 'eggs', amount: physicalEggAmount(stored, displayEra, code) };
  }

  const per = unitsPerWhole(code);
  if (per) {
    if (!Number.isInteger(stored)) return 'invalid';
    return { key: 'servings', amount: stored / per };
  }
  if (!isExactHalfStep(stored)) return 'invalid';
  return { key: 'pcs', amount: stored };
}

function addMeasured(target: UnitAmounts, row: QuantitySource, era: DiscrepancyQuantityEra | undefined) {
  const stored = Math.abs(Number(row.difference) || 0);
  if (!stored) return;
  const measured = measureStored(stored, row.stock_unit_code, row.created_at, era);
  if (measured === 'invalid') {
    target.invalid = 1;
    return;
  }
  target[measured.key] = (target[measured.key] ?? 0) + measured.amount;
}

function mergeAmounts(left: UnitAmounts, right: UnitAmounts): UnitAmounts {
  const merged: UnitAmounts = { ...left };
  for (const [key, amount] of Object.entries(right)) {
    merged[key] = (merged[key] ?? 0) + amount;
  }
  return merged;
}

function formatMeasureTotal(key: string, amount: number): string {
  if (key === 'pcs') return formatEraStockQuantity(amount, 'piece');
  if (key === 'eggs') return formatPhysicalPortion(amount, 'egg');
  if (key === 'unresolved_eggs') return '—';
  if (key === 'servings') return formatPhysicalPortion(amount, 'serving');
  if (key === 'invalid') return 'Invalid quantity';
  return key;
}

function formatUnitAmounts(amounts: UnitAmounts): string {
  const keys = Object.keys(amounts)
    .filter((key) => amounts[key])
    .sort((a, b) => {
      const ai = MEASURE_ORDER.indexOf(a);
      const bi = MEASURE_ORDER.indexOf(b);
      const ar = ai === -1 ? MEASURE_ORDER.length : ai;
      const br = bi === -1 ? MEASURE_ORDER.length : bi;
      if (ar !== br) return ar - br;
      return a.localeCompare(b);
    });
  if (keys.length === 0) return '0';
  return keys.map((key) => formatMeasureTotal(key, amounts[key])).join(' · ');
}

/**
 * Magnitude of each discrepancy, grouped by the unit its row label uses.
 * While the cutover request is unresolved, the egg subtotal is "—" and other units stay.
 */
export function formatDiscrepancyQuantityTotal(
  rows: readonly QuantitySource[],
  era?: DiscrepancyQuantityEra,
): string {
  const amounts: UnitAmounts = {};
  for (const row of rows) addMeasured(amounts, row, era);
  return formatUnitAmounts(amounts);
}

export function summarizeIssueRecords(
  transfers: readonly DiscrepancyUnitRow[],
  returns: readonly DiscrepancyUnitRow[],
  era?: DiscrepancyQuantityEra,
): IssueCompanyTotals {
  const all = [...transfers, ...returns];
  return {
    totalUnits: formatDiscrepancyQuantityTotal(all, era),
    transferUnits: formatDiscrepancyQuantityTotal(transfers, era),
    returnUnits: formatDiscrepancyQuantityTotal(returns, era),
    openCount: all.filter((row) => (row.status ?? 'open') === 'open').length,
    resolvedCount: all.filter((row) => row.status === 'resolved').length,
    recordCount: all.length,
  };
}

function emptyBranchStats() {
  return {
    transferAmounts: {} as UnitAmounts,
    returnAmounts: {} as UnitAmounts,
    transferRecords: 0,
    returnRecords: 0,
    openCount: 0,
    resolvedCount: 0,
    name: '',
  };
}

function sortIssueBranches(a: IssueBranchRow, b: IssueBranchRow): number {
  if (a.isMain !== b.isMain) return a.isMain ? 1 : -1;
  return a.branchName.localeCompare(b.branchName);
}

function addRecord(
  stats: ReturnType<typeof emptyBranchStats>,
  row: DiscrepancyUnitRow,
  kind: 'transfer' | 'return',
  era: DiscrepancyQuantityEra | undefined,
) {
  if (kind === 'transfer') {
    addMeasured(stats.transferAmounts, row, era);
    stats.transferRecords += 1;
  } else {
    addMeasured(stats.returnAmounts, row, era);
    stats.returnRecords += 1;
  }
  if ((row.status ?? 'open') === 'open') stats.openCount += 1;
  else if (row.status === 'resolved') stats.resolvedCount += 1;
  stats.name = row.branch_name || stats.name;
}

/** Selling + Main catalog rows, plus any extra branches that already have records in range. */
export function buildIssueBranchRows(
  transfers: readonly TransferDiscrepancyReportItem[],
  returns: readonly ReturnDiscrepancyReportItem[],
  branches: readonly Branch[] | undefined,
  era?: DiscrepancyQuantityEra,
): IssueBranchRow[] {
  const stats = new Map<string, ReturnType<typeof emptyBranchStats>>();
  const bump = (row: DiscrepancyUnitRow, kind: 'transfer' | 'return') => {
    const current = stats.get(row.branch_id) ?? emptyBranchStats();
    addRecord(current, row, kind, era);
    stats.set(row.branch_id, current);
  };
  for (const row of transfers) bump(row, 'transfer');
  for (const row of returns) bump(row, 'return');

  const known = new Map((branches ?? []).map((branch) => [branch.id, branch]));
  const rows: IssueBranchRow[] = [];
  const seen = new Set<string>();

  for (const branch of branches ?? []) {
    if (!branch.is_active && !stats.has(branch.id)) continue;
    const itemStats = stats.get(branch.id) ?? emptyBranchStats();
    seen.add(branch.id);
    rows.push({
      branchId: branch.id,
      branchName: branch.name,
      isMain: Boolean(branch.is_main_branch),
      isActive: Boolean(branch.is_active),
      quantityLabel: formatUnitAmounts(mergeAmounts(itemStats.transferAmounts, itemStats.returnAmounts)),
      transferRecords: itemStats.transferRecords,
      returnRecords: itemStats.returnRecords,
      openCount: itemStats.openCount,
      resolvedCount: itemStats.resolvedCount,
    });
  }

  for (const [branchId, itemStats] of stats) {
    if (seen.has(branchId)) continue;
    const catalog = known.get(branchId);
    rows.push({
      branchId,
      branchName: catalog?.name ?? itemStats.name ?? 'Branch',
      isMain: Boolean(catalog?.is_main_branch),
      isActive: Boolean(catalog?.is_active ?? true),
      quantityLabel: formatUnitAmounts(mergeAmounts(itemStats.transferAmounts, itemStats.returnAmounts)),
      transferRecords: itemStats.transferRecords,
      returnRecords: itemStats.returnRecords,
      openCount: itemStats.openCount,
      resolvedCount: itemStats.resolvedCount,
    });
  }

  return rows.sort(sortIssueBranches);
}

export function issueBranchMeta(row: IssueBranchRow): string {
  const records = row.transferRecords + row.returnRecords;
  if (records === 0) return 'No records in this range';
  return `${row.quantityLabel} · ${records} ${records === 1 ? 'record' : 'records'}`;
}

export function issueBranchBadge(
  row: IssueBranchRow,
): { label: string; tone: 'danger' | 'success' | 'neutral' } {
  if (row.openCount > 0) {
    return { label: `${row.openCount} open`, tone: 'danger' };
  }
  if (row.resolvedCount > 0) {
    return { label: 'Resolved', tone: 'success' };
  }
  return { label: '—', tone: 'neutral' };
}
