import { withStockUnits } from './stockUnitService';
import { supabase } from '@/lib/supabase';
import { readAllPages, type PageSort } from '@/lib/postgrestPages';
import { listProducts } from '@/services/productService';
import { parseStockUses } from '@/features/pos/posAvailability';
import type { Branch, BranchInventory, BranchProduct, InventoryItem, Product } from '@/types/models';

/**
 * Cashier catalog RPCs are `RETURNS TABLE` and stable. PostgREST applies `order`, `or`, and `limit`
 * to that table, so `max_rows` caps each response rather than the function. The SQL already orders
 * by product name, then product id. product id is unique in each result: one row per branch product.
 */
const cashierCatalogOrder: readonly PageSort[] = [
  { column: 'product_name', ascending: true },
  { column: 'product_id', ascending: true },
];

function readCashierCatalog<T extends { product_id: string; product_name: string }>(
  fn: 'list_cashier_pos_inventory' | 'list_cashier_local_purchase_catalog' | 'list_cashier_day_stock',
): Promise<T[]> {
  return readAllPages<T>(
    () => supabase.rpc(fn),
    cashierCatalogOrder,
    (row) => row.product_id,
    (row) => [row.product_name, row.product_id],
  );
}

type CashierPosInventoryRow = {
  branch_id: string;
  branch_name: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  selling_price: number;
  quantity_on_hand: number | null;
  updated_at: string | null;
  variants: Array<{ id: string; name: string; selling_price: number; sellable_quantity?: number }> | null;
  inventory_mode: Product['inventory_mode'];
  /** Units that can be sold from ingredient stock. Equals quantity_on_hand for products without a recipe. */
  sellable_quantity?: number | null;
  stock_uses?: unknown;
};

export async function listInventory(branch: Branch, activeOnly = false): Promise<InventoryItem[]> {
  const [products, balances, catalog] = await Promise.all([
    listProducts({ activeOnly: branch.is_main_branch ? activeOnly : false }),
    readAllPages<BranchInventory>(
      () => supabase.from('branch_inventory').select('*').eq('branch_id', branch.id),
      [{ column: 'id', ascending: true }],
      (row) => row.id,
      (row) => [row.id],
    ),
    branch.is_main_branch
      ? Promise.resolve([] as BranchProduct[])
      : readAllPages<BranchProduct>(
          () => supabase.from('branch_products').select('*').eq('branch_id', branch.id),
          [{ column: 'product_id', ascending: true }],
          (row) => row.product_id,
          (row) => [row.product_id],
        ),
  ]);

  const balanceByProduct = new Map(balances.map((balance) => [balance.product_id, balance]));
  const catalogByProduct = new Map(catalog.map((entry) => [entry.product_id, entry]));

  return products.flatMap((product) => {
    const balance = balanceByProduct.get(product.id);
    const branchProduct = catalogByProduct.get(product.id);

    if (
      !branch.is_main_branch &&
      !(branchProduct?.is_active && product.is_active) &&
      (balance?.quantity_on_hand ?? 0) <= 0
    ) {
      return [];
    }

    return [{
      branch,
      product: branchProduct && product.sell_in_pos !== false
        ? { ...product, selling_price: Number(branchProduct.selling_price) }
        : { ...product, selling_price: product.selling_price == null ? null : Number(product.selling_price) },
      // A missing balance is genuine zero stock only after the balance pages above all succeeded.
      quantity_on_hand: balance?.quantity_on_hand ?? 0,
      updated_at: balance?.updated_at ?? null,
      branch_product: branchProduct
        ? { ...branchProduct, selling_price: Number(branchProduct.selling_price) }
        : null,
    }];
  });
}

/**
 * Saved product categories by product id, for the category icons on cashier screens. The cashier RPCs do not return
 * the category, but cashiers can read active products. Icons are decoration: if this read fails the lists still load
 * and show the neutral "Category not set" indicator.
 */
export async function listCashierProductCategories(): Promise<Map<string, Product['product_category']>> {
  try {
    const rows = await readAllPages<Pick<Product, 'id' | 'product_category'>>(
      () => supabase.from('products').select('id, product_category').is('archived_at', null),
      [{ column: 'id', ascending: true }],
      (row) => row.id,
      (row) => [row.id],
    );
    return new Map(rows.map((row) => [row.id, row.product_category]));
  } catch {
    return new Map();
  }
}

export async function listCashierPosInventory(): Promise<InventoryItem[]> {
  const [rows, categories] = await Promise.all([
    readCashierCatalog<CashierPosInventoryRow>('list_cashier_pos_inventory'),
    listCashierProductCategories(),
  ]);

  return rows.map((row) => {
    const branch: Branch = {
      id: row.branch_id,
      name: row.branch_name,
      code: '',
      address: null,
      is_main_branch: false,
      is_active: true,
      receiving_mode: 'cashier_confirm',
      created_at: '',
      updated_at: '',
    };
    const product: Product = {
      id: row.product_id,
      name: row.product_name,
      sku: row.product_sku,
      description: null,
      selling_price: Number(row.selling_price),
      product_category: categories.get(row.product_id) ?? null,
      is_active: true,
      inventory_mode: row.inventory_mode ?? 'piece_stock',
      closing_stock_behavior: 'keep_at_branch',
      created_at: '',
      updated_at: '',
    };
    return {
      branch,
      product,
      // In the POS list quantity_on_hand is the SELLABLE quantity: the product's own stock when it has no recipe
      // (unchanged), otherwise what its ingredients can supply. The raw balance is not needed on this screen.
      quantity_on_hand:
        row.sellable_quantity != null
          ? Number(row.sellable_quantity)
          : row.quantity_on_hand == null
            ? 0
            : Number(row.quantity_on_hand),
      stock_uses: parseStockUses(row.stock_uses),
      updated_at: row.updated_at,
      branch_product: {
        branch_id: row.branch_id,
        product_id: row.product_id,
        selling_price: Number(row.selling_price),
        is_active: true,
        created_at: '',
        updated_at: row.updated_at ?? '',
      },
      variants: (row.variants ?? []).map((variant) => ({
        ...variant,
        selling_price: Number(variant.selling_price),
        ...(variant.sellable_quantity == null ? {} : { sellable_quantity: Number(variant.sellable_quantity) }),
      })),
    };
  });
}

export async function initializeMainInventory(
  items: Array<{ product_id: string; quantity: number | string }>,
  notes: string | null,
  idempotencyKey: string,
): Promise<void> {
  const { error } = await supabase.rpc('initialize_main_branch_inventory', { p_items: items, p_notes: notes, p_idempotency_key: idempotencyKey });
  if (error) throw error;
}

export type LocalPurchaseCatalogRow = {
  stock_unit_code?: import('@/lib/stockUnits').StockUnitCode | null;
  product_id: string;
  product_name: string;
  product_sku: string;
  quantity_on_hand: number;
  /** Saved category, for the category icon. Not part of the RPC; added from the products table. */
  product_category?: Product['product_category'];
};

async function readListCashierLocalPurchaseCatalog(): Promise<LocalPurchaseCatalogRow[]> {
  const [rows, categories] = await Promise.all([
    readCashierCatalog<LocalPurchaseCatalogRow>('list_cashier_local_purchase_catalog'),
    listCashierProductCategories(),
  ]);
  return rows.map((row) => ({
    ...row,
    product_category: categories.get(row.product_id) ?? null,
    quantity_on_hand: Number(row.quantity_on_hand),
  }));
}

/** Selling-branch local purchase (PCS). Does not create a Main transfer. */
export async function recordBranchLocalPurchase(
  items: Array<{ product_id: string; quantity: string }>,
  notes: string | null,
  idempotencyKey: string,
): Promise<string> {
  const { data, error } = await supabase.rpc('record_branch_local_purchase', {
    p_items: items,
    p_notes: notes,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return data as string;
}

/** Creates one universal drink and its first purchase at the signed-in cashier's branch. */
export async function createCashierDrinkPurchase(input: {
  name: string;
  sellingPrice: string;
  quantity: string;
  idempotencyKey: string;
}): Promise<string> {
  const { data, error } = await supabase.rpc('create_cashier_drink_purchase', {
    p_name: input.name,
    p_selling_price: input.sellingPrice,
    p_quantity: input.quantity,
    p_idempotency_key: input.idempotencyKey,
  });
  if (error) throw error;
  return data;
}

export async function listCashierLocalPurchaseCatalog(...args: Parameters<typeof readListCashierLocalPurchaseCatalog>) {
  return withStockUnits(await readListCashierLocalPurchaseCatalog(...args));
}

export async function listCashierDayStock() {
  return readCashierCatalog<{
    product_id: string;
    product_name: string;
    on_hand: number;
    awaiting_return: number;
    available: number;
    stock_unit_code: import('@/lib/stockUnits').StockUnitCode | null;
  }>('list_cashier_day_stock');
}
