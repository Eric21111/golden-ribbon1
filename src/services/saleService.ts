import type {
  SalePricingProgram,
  SalePricingProgramSetting,
} from '@/features/pos/pricingPrograms';
import { getTodayRangeManila } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import { isSaleId, reportSaleReadError } from '@/lib/saleErrors';
import type {
  Branch,
  BranchDailySalesItem,
  BranchSalesReportItem,
  ManagerDashboardMetrics,
  OwnerDailyProductSummaryItem,
  OwnerDashboardMetrics,
  OwnerTodayBranchSales,
  Product,
  ProductSalesReportItem,
  Profile,
  SaleStatus,
  Shift,
} from '@/types/models';

export type Sale = {
  payment_method?: import('@/features/sales/paymentMethods').PaymentMethod | null;
  id: string;
  sale_number: string;
  branch_id: string;
  shift_id: string;
  cashier_id: string;
  subtotal: number;
  total_amount: number;
  amount_paid: number;
  change_amount: number;
  status: SaleStatus;
  sold_at: string;
  created_at: string;
  pricing_program?: SalePricingProgram | null;
  catalog_subtotal?: number | null;
  discount_amount?: number | null;
};

export type SaleItem = {
  stock_per_unit?: Record<string, number> | null;
  void_history?: { id: string; quantity: number; amount: number; reason: string; note: string; at: string; cashier_id: string }[];
  id: string;
  sale_id: string;
  product_id: string;
  variant_id: string | null;
  variant_name: string | null;
  /** The drink chosen with this meal (Drink Choice), if its option includes one. */
  drink_product_id?: string | null;
  drink_name?: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
  catalog_unit_price?: number | null;
  discount_amount?: number | null;
  created_at: string;
  product?: Product | null;
};

export type SaleWithRelations = Sale & {
  branch?: Branch | null;
  cashier?: Pick<Profile, 'id' | 'full_name'> | null;
  cashier_name?: string | null;
  shift?: Shift | null;
};

export type SaleDetails = Sale & {
  branch?: Branch | null;
  cashier?: Pick<Profile, 'id' | 'full_name'> | null;
  shift?: Shift | null;
  items: SaleItem[];
};

export async function voidCashierSaleItem(item: SaleItem, quantity: number, reason: string, note: string) {
  const { error } = await supabase.rpc('void_cashier_sale_item', {
    p_item: item.id, p_expected_quantity: item.quantity, p_quantity: quantity, p_reason: reason, p_note: note,
  });
  if (error) throw error;
}

export type SaleRequest = {
  paymentMethod?: import('@/features/sales/paymentMethods').PaymentMethod; // absent on pre-upgrade saved requests
  shiftId: string;
  /** drink_product_id is only present for a meal option that includes a drink (Drink Choice). */
  items: { product_id: string; variant_id: string | null; quantity: number; drink_product_id?: string }[];
  amountPaid: string;
  key: string;
  pricingProgram?: SalePricingProgram;
};

/** Never silently downgrade to an RPC that may use different stock deduction rules. */
export async function confirmSale(request: SaleRequest): Promise<Sale> {
  const pricingProgram = request.pricingProgram ?? 'standard';
  const full = await supabase.rpc('confirm_sale', {
    p_shift_id: request.shiftId,
    p_items: request.items,
    p_amount_paid: request.amountPaid,
    p_idempotency_key: request.key,
    p_pricing_program: pricingProgram,
    ...(request.paymentMethod ? { p_payment_method: request.paymentMethod } : {}),
  });
  if (full.error) throw full.error;
  if (!full.data || !isSaleId(full.data.id) || full.data.shift_id !== request.shiftId
      || (request.paymentMethod && full.data.payment_method !== request.paymentMethod)
      || typeof full.data.sale_number !== 'string' || !full.data.sale_number
      || full.data.total_amount == null || !Number.isFinite(Number(full.data.total_amount)) || Number(full.data.total_amount) < 0) {
    // The transaction may have committed: keep the key for an identical retry.
    throw new Error('The sale confirmation response could not be verified.');
  }
  return full.data;
}

/** Loads server pricing settings so POS preview matches confirm_sale. */
export async function listSalePricingProgramSettings(): Promise<
  Partial<Record<SalePricingProgram, SalePricingProgramSetting>>
> {
  const { data, error } = await supabase
    .from('sale_pricing_program_settings')
    .select('program, discount_percent, pricing_mode, fixed_amount, label');
  if (error) throw error;
  const map: Partial<Record<SalePricingProgram, SalePricingProgramSetting>> = {};
  for (const row of data ?? []) {
    const program = row.program as SalePricingProgram;
    map[program] = {
      program,
      discount_percent: row.discount_percent == null ? null : Number(row.discount_percent),
      pricing_mode: (row.pricing_mode as SalePricingProgramSetting['pricing_mode']) ?? null,
      fixed_amount: row.fixed_amount == null ? null : Number(row.fixed_amount),
      label: row.label,
    };
  }
  return map;
}

export async function listShiftSales(shiftId: string): Promise<SaleWithRelations[]> {
  const rows: SaleWithRelations[] = [];
  for (let page = 0; ; page++) {
    const { data, error } = await supabase
      .from('sales')
      .select('*, branch:branches(*), cashier:profiles!sales_cashier_id_fkey(id, full_name)')
      .eq('shift_id', shiftId)
      .order('sold_at', { ascending: false })
      .order('id')
      .range(page * 100, page * 100 + 99);
    if (error?.code === 'PGRST103' && page > 0) return rows;
    if (error) { reportSaleReadError('list', error); throw error; }
    rows.push(...(data as unknown as SaleWithRelations[] ?? []));
    if (!data || data.length < 100) return rows;
  }
}

export async function getSale(id: string): Promise<SaleDetails> {
  if (!isSaleId(id)) throw { code: 'INVALID_SALE_ID', message: 'Invalid sale ID.' };
  const { data: saleData, error: saleError } = await supabase
    .from('sales')
    .select('*, branch:branches(*), cashier:profiles!sales_cashier_id_fkey(id, full_name), shift:shifts(*)')
    .eq('id', id)
    .single();
  if (saleError) { reportSaleReadError('header', saleError); throw saleError; }

  const { data: itemsData, error: itemsError } = await supabase
    .from('sale_items')
    .select('*, product:products!sale_items_product_id_fkey(*)')
    .eq('sale_id', id)
    .order('subtotal', { ascending: false });
  if (itemsError) { reportSaleReadError('items', itemsError); throw itemsError; }

  return {
    ...(saleData as unknown as SaleWithRelations),
    items: (itemsData as unknown as SaleItem[]) ?? [],
  };
}

/** One keyset page. config max_rows is 1000; the cursor walks every following page. */
const BRANCH_SALES_LOG_PAGE_SIZE = 100;

/** Rows after (sold_at DESC, id ASC). A later insert or void cannot shift this cursor. */
function branchSalesLogCursor(soldAt: string, id: string): string {
  return `sold_at.lt.${soldAt},and(sold_at.eq.${soldAt},id.gt.${id})`;
}

export async function listBranchSalesLog(
  branchId: string,
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  startDate?: string,
  endDate?: string,
): Promise<SaleWithRelations[]> {
  const bounds =
    rangeType === 'today'
      ? getTodayRangeManila()
      : rangeType === 'custom' && startDate && endDate
        ? { start: startDate, end: endDate }
        : null;
  const rows: SaleWithRelations[] = [];
  const seen = new Set<string>();
  let cursor: { sold_at: string; id: string } | null = null;
  for (;;) {
    let query = supabase
      .from('sales')
      .select('*, cashier:profiles!sales_cashier_id_fkey(id, full_name)')
      .eq('branch_id', branchId)
      .eq('status', 'completed')
      .order('sold_at', { ascending: false })
      .order('id', { ascending: true });
    if (bounds) query = query.gte('sold_at', bounds.start).lt('sold_at', bounds.end);
    if (cursor) query = query.or(branchSalesLogCursor(cursor.sold_at, cursor.id));

    const { data, error } = await query.limit(BRANCH_SALES_LOG_PAGE_SIZE);
    // An unsatisfiable follow-up page is the end of the log, not a failed read.
    if (error?.code === 'PGRST103' && rows.length > 0) return rows;
    if (error) throw error;
    const batch = (data as unknown as SaleWithRelations[]) ?? [];
    for (const row of batch) {
      if (!row?.id || !row.sold_at || seen.has(row.id)) {
        throw new Error('Branch sales history could not be loaded completely. Retry.');
      }
      seen.add(row.id);
    }
    rows.push(...batch);
    if (batch.length < BRANCH_SALES_LOG_PAGE_SIZE) return rows;
    const last = batch[batch.length - 1]!;
    cursor = { sold_at: last.sold_at, id: last.id };
  }
}

export async function reportBranchDailySales(
  branchId: string,
  rangeType: 'today' | 'custom' | 'all_time' = 'all_time',
  startDate?: string,
  endDate?: string,
): Promise<BranchDailySalesItem[]> {
  const { data, error } = await supabase.rpc('report_branch_daily_sales', {
    p_branch_id: branchId,
    p_range_type: rangeType,
    p_start_date: startDate || null,
    p_end_date: endDate || null,
  });
  if (error) throw error;
  return (data as unknown as BranchDailySalesItem[]) ?? [];
}

export async function reportSalesByBranch(
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  startDate?: string,
  endDate?: string
): Promise<BranchSalesReportItem[]> {
  const { data, error } = await supabase.rpc('report_sales_by_branch', {
    p_range_type: rangeType,
    p_start_date: startDate || null,
    p_end_date: endDate || null,
  });
  if (error) throw error;
  return (data as unknown as BranchSalesReportItem[]) ?? [];
}

/** Owner company totals: active selling branches plus inactive branches with sales in range. */
export async function reportOwnerSalesByBranch(
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  startDate?: string,
  endDate?: string
): Promise<BranchSalesReportItem[]> {
  const { data, error } = await supabase.rpc('report_owner_sales_by_branch', {
    p_range_type: rangeType,
    p_start_date: startDate || null,
    p_end_date: endDate || null,
  });
  if (error) throw error;
  return (data as unknown as BranchSalesReportItem[]) ?? [];
}

export async function reportProductSales(
  rangeType: 'today' | 'custom' | 'all_time' = 'today',
  branchId?: string,
  startDate?: string,
  endDate?: string
): Promise<ProductSalesReportItem[]> {
  const { data, error } = await supabase.rpc('report_product_sales', {
    p_range_type: rangeType,
    p_branch_id: branchId || null,
    p_start_date: startDate || null,
    p_end_date: endDate || null,
  });
  if (error) throw error;
  return (data as unknown as ProductSalesReportItem[]) ?? [];
}

function missingDeployedFunction(error: unknown, name: string): boolean {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? '');
  return code === 'PGRST202' || new RegExp(`could not find the function public\\.${name}`, 'i').test(message);
}

/** Today's completed sales per selling branch, including branches deactivated since they sold today.
 * Until the get_owner_today_branch_sales migration is applied, falls back to the active-branch report. */
export async function getOwnerTodayBranchSales(): Promise<OwnerTodayBranchSales> {
  const { data, error } = await supabase.rpc('get_owner_today_branch_sales');
  if (error && missingDeployedFunction(error, 'get_owner_today_branch_sales')) {
    return { business_date: null, branches: await reportSalesByBranch('today') };
  }
  if (error) throw error;
  const result = data as unknown as Partial<OwnerTodayBranchSales> | null;
  return { business_date: result?.business_date ?? null, branches: result?.branches ?? [] };
}

export async function getOwnerDashboardMetrics(): Promise<OwnerDashboardMetrics> {
  const { data, error } = await supabase.rpc('get_owner_dashboard_metrics');
  if (error) throw error;
  return data as unknown as OwnerDashboardMetrics;
}

export async function getOwnerDailyProductSummary(): Promise<OwnerDailyProductSummaryItem[]> {
  const { data, error } = await supabase.rpc('get_owner_daily_product_summary');
  if (error) throw error;
  return (data as unknown as OwnerDailyProductSummaryItem[]) ?? [];
}

export async function getManagerDashboardMetrics(): Promise<ManagerDashboardMetrics> {
  const { data, error } = await supabase.rpc('get_manager_dashboard_metrics');
  if (error) throw error;
  return data as unknown as ManagerDashboardMetrics;
}

export async function getManagerRecentSales(limit = 5): Promise<SaleWithRelations[]> {
  const { data, error } = await supabase.rpc('get_manager_recent_sales', {
    p_limit: limit,
  });
  if (error) throw error;
  return (data as unknown as SaleWithRelations[]) ?? [];
}
