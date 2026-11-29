import { supabase } from '@/lib/supabase';
import { formatCatalogPrice } from '@/lib/format';
import { cartLineKey } from '@/lib/money';
import { readAllPages, type PageSort } from '@/lib/postgrestPages';
import type { DrinkChoicePayload } from '@/features/products/drinkChoiceMapping';
import type { StockUsePayload } from '@/features/products/stockUseMapping';
import type { ClosingStockBehavior, Product, ProductDrinkChoice, ProductStockUse, ProductVariant } from '@/types/models';

interface ProductFilters {
  search?: string;
  activeOnly?: boolean;
}

const PRODUCT_ORDER: PageSort[] = [
  { column: 'name', ascending: true },
  { column: 'id', ascending: true },
];

export async function listProducts(filters: ProductFilters = {}): Promise<Product[]> {
  const search = filters.search?.trim();
  const safeSearch = search ? search.replace(/[,%()]/g, ' ').trim() : '';
  return readAllPages<Product>(
    () => {
      let query = supabase.from('products').select('*').is('archived_at', null);
      if (filters.activeOnly) query = query.eq('is_active', true);
      if (safeSearch) query = query.or(`name.ilike.%${safeSearch}%,sku.ilike.%${safeSearch}%`);
      return query;
    },
    PRODUCT_ORDER,
    (row) => row.id,
    (row) => [row.name, row.id],
  );
}

export type CashierDrinkOrigin = {
  branch_name: string;
  cashier_name: string;
  created_at: string;
};

/** Main Branch Manager only. Empty when this product was not created by a cashier. */
export async function getCashierDrinkOrigin(productId: string): Promise<CashierDrinkOrigin | null> {
  const { data, error } = await supabase.rpc('cashier_drink_origin', { p_product_id: productId });
  if (error) throw error;
  return data?.[0] ?? null;
}

export async function getProduct(id: string): Promise<Product> {
  const { data, error } = await supabase.from('products').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

/** Refreshes checkout prices for cart lines (product + optional variant). Keyed by cartLineKey. */
export async function getCashierLineSellingPrices(
  lines: Array<{ product_id: string; variant_id: string | null }>,
): Promise<Record<string, number>> {
  if (!lines.length) return {};
  // A price depends on product + option only. A meal sold with different drinks is several cart lines but one price, and
  // get_cashier_line_prices answers once per distinct product/option, so ask (and count) per distinct pair.
  const distinct = new Map<string, { product_id: string; variant_id: string | null }>();
  for (const { product_id, variant_id } of lines) distinct.set(cartLineKey(product_id, variant_id), { product_id, variant_id });
  const { data, error } = await supabase.rpc('get_cashier_line_prices', {
    p_lines: [...distinct.values()],
  });
  if (error) throw error;
  if ((data ?? []).length !== distinct.size) {
    throw new Error('A product or variant is no longer available in this branch catalog.');
  }
  return Object.fromEntries(
    (data ?? []).map((row) => [cartLineKey(row.product_id, row.variant_id), Number(row.selling_price)]),
  );
}

export type CreateCompleteProductInput = {
  name: string;
  sku: string;
  description: string | null;
  variants: Array<{ name: string; default_price: string }>;
  branches: Array<{
    branch_id: string;
    selling_price?: string;
    variants?: Array<{ name: string; selling_price: string }>;
  }>;
  selling_price?: string | null;
  closingStockBehavior?: ClosingStockBehavior;
  inventoryMode?: import('@/types/models').InventoryMode;
  /** Stock Used Per Order, saved with the product (see stockUseMapping.ts). Omitted/empty = no recipes. */
  stockUses?: StockUsePayload[];
  /** Eligible drinks of each option that includes a drink (see drinkChoiceMapping.ts). Omitted/empty = none. */
  drinkChoices?: DrinkChoicePayload[];
};

export type InventoryProductInput = {
  stockUnitCode?: import('@/lib/stockUnits').StockUnitCode;
  name: string;
  sku: string;
  description: string | null;
  closingStockBehavior?: ClosingStockBehavior;
};

export type UpdateInventoryProductInput = InventoryProductInput & {
  productId: string;
  isActive: boolean;
};

/** Includes archived SKUs so a new product cannot reuse one that is only hidden. */
export async function listProductSkus(): Promise<string[]> {
  const rows = await readAllPages<{ id: string; sku: string }>(
    () => supabase.from('products').select('id, sku'),
    [{ column: 'id', ascending: true }],
    (row) => row.id,
    (row) => [row.id],
  );
  return rows.map((row) => row.sku);
}

export async function createCompleteProduct(input: CreateCompleteProductInput): Promise<Product> {
  const { data, error } = await supabase.rpc('create_complete_product', {
    p_name: input.name,
    p_sku: input.sku,
    p_description: input.description,
    p_variants: input.variants,
    p_branches: input.branches,
    p_selling_price: input.selling_price ?? null,
    p_inventory_mode: input.inventoryMode ?? 'piece_stock',
    p_closing_stock_behavior: input.closingStockBehavior ?? 'keep_at_branch',
    p_stock_uses: input.stockUses ?? null,
    p_drink_choices: input.drinkChoices ?? null,
  });
  if (error) throw error;
  return data;
}

/** Stock-only product: no selling price, hidden from POS, still usable as a meal component. */
export async function createInventoryProduct(input: InventoryProductInput): Promise<Product> {
  const { data, error } = await supabase.rpc('create_portion_stock_product', {
    p_stock_unit_code: input.stockUnitCode ?? 'piece',
    p_name: input.name,
    p_sku: input.sku,
    p_description: input.description,
    p_closing_stock_behavior: input.closingStockBehavior ?? 'keep_at_branch',
  });
  if (error) throw error;
  return data;
}

/** Rename or deactivate a stock-only product. Does not change its price, stock, or movement history. */
export async function updateInventoryProduct(input: UpdateInventoryProductInput): Promise<Product> {
  const { data, error } = await supabase.rpc('update_inventory_product', {
    p_product_id: input.productId,
    p_name: input.name,
    p_sku: input.sku,
    p_description: input.description,
    p_is_active: input.isActive,
    p_closing_stock_behavior: input.closingStockBehavior ?? null,
  });
  if (error) throw error;
  return data;
}

/** Saves the wizard category used by the stock and drink pickers. Does not change price or stock. */
export async function setProductCategory(
  productId: string,
  category: 'meals' | 'snacks' | 'drinks' | 'extras' | 'supplies',
): Promise<Product> {
  const { data, error } = await supabase.rpc('set_product_category', {
    p_product_id: productId,
    p_category: category,
  });
  if (error) throw error;
  return data;
}

/** Sets Product Status only. Does not change price, stock, or whether it is sold separately. */
export async function setProductStatus(productId: string, isActive: boolean): Promise<Product> {
  const { data, error } = await supabase.rpc('set_product_status', {
    p_product_id: productId,
    p_is_active: isActive,
  });
  if (error) throw error;
  return data;
}

/** Turns POS selling on or off without rewriting stock. Turning it on requires a real selling price. */
export async function setProductSellInPos(productId: string, sellInPos: boolean): Promise<Product> {
  const { data, error } = await supabase.rpc('set_product_sell_in_pos', {
    p_product_id: productId,
    p_sell_in_pos: sellInPos,
  });
  if (error) throw error;
  return data;
}

export async function setProductNonReturnable(
  productId: string,
  isNonReturnable: boolean,
): Promise<Product> {
  const { data, error } = await supabase.rpc('set_product_non_returnable', {
    p_product_id: productId,
    p_is_non_returnable: isNonReturnable,
  });
  if (error) throw error;
  return data;
}

export type UpdateCompleteProductInput = {
  productId: string;
  name: string;
  sku: string;
  description: string | null;
  isActive: boolean;
  closingStockBehavior?: ClosingStockBehavior | null;
  variants: Array<{ id: string | null; name: string; default_price: string }>;
  deletedVariantIds: string[];
  branches: Array<{
    branch_id: string;
    selling_price?: string;
    variants?: Array<{ name: string; selling_price: string }>;
  }>;
  selling_price?: string | null;
  /**
   * undefined = leave every saved recipe untouched (an unrelated edit must never rewrite them).
   * An array = the COMPLETE new set, replacing the saved one; [] removes them all.
   */
  stockUses?: StockUsePayload[];
  /** Same rule for drink choices: undefined = untouched, an array = the complete new set, [] = remove them all. */
  drinkChoices?: DrinkChoicePayload[];
};

export async function updateCompleteProduct(input: UpdateCompleteProductInput): Promise<Product> {
  const { data, error } = await supabase.rpc('update_complete_product', {
    p_product_id: input.productId,
    p_name: input.name,
    p_sku: input.sku,
    p_description: input.description,
    p_is_active: input.isActive,
    p_variants: input.variants,
    p_deleted_variant_ids: input.deletedVariantIds,
    p_branches: input.branches,
    p_selling_price: input.selling_price ?? null,
    p_closing_stock_behavior: input.closingStockBehavior ?? null,
    p_stock_uses: input.stockUses ?? null,
    p_drink_choices: input.drinkChoices ?? null,
  });
  if (error) throw error;
  return data;
}

export async function updateProductVariant(
  variantId: string,
  name: string,
  defaultPrice: string,
): Promise<ProductVariant> {
  const { data, error } = await supabase.rpc('update_product_variant', {
    p_variant_id: variantId,
    p_new_name: name,
    p_new_default_price: defaultPrice,
  });
  if (error) throw error;
  return { ...data, default_price: Number(data.default_price) };
}

export async function updateBranchProductVariantPrice(
  branchVariantId: string,
  sellingPrice: string,
): Promise<void> {
  const { error } = await supabase.rpc('update_branch_product_variant_price', {
    p_branch_variant_id: branchVariantId,
    p_selling_price: sellingPrice,
  });
  if (error) throw error;
}

export async function listProductVariants(productId: string): Promise<ProductVariant[]> {
  const { data, error } = await supabase
    .from('product_variants')
    .select('*')
    .eq('product_id', productId)
    .order('sort_order');
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, default_price: Number(row.default_price) }));
}

/** Saved Drink Choices of a product (one row per eligible drink of each option that includes one). */
export async function listProductDrinkChoices(productId: string): Promise<ProductDrinkChoice[]> {
  const { data, error } = await supabase
    .from('product_drink_choices')
    .select('*')
    .eq('product_id', productId)
    .order('created_at')
    .order('id');
  if (error) throw error;
  return data ?? [];
}

/** Saved Stock Used Per Order lines of a product (product-level and per variant), oldest first. */
export async function listProductStockUses(productId: string): Promise<ProductStockUse[]> {
  const { data, error } = await supabase
    .from('product_stock_uses')
    .select('*')
    .eq('product_id', productId)
    .order('created_at')
    .order('id');
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

export async function configureProductVariants(
  productId: string,
  variants: Array<{ name: string; default_price: number; is_active: boolean }>,
): Promise<void> {
  const { error } = await supabase.rpc('configure_product_variants', {
    p_product_id: productId,
    p_variants: variants.map((variant) => ({
      name: variant.name,
      default_price: formatCatalogPrice(variant.default_price),
      is_active: variant.is_active,
    })),
  });
  if (error) throw error;
}

/**
 * Ids of every product that has configured options (any product_variants row). Branch Catalogs uses it to tell "no options
 * set up here" from a genuine single-price product, the same way the database does when it decides what the POS may sell.
 */
export async function listArchivedProducts(search = ''): Promise<Product[]> {
  const term = search.trim();
  const safeSearch = term ? term.replace(/[,%()]/g, ' ').trim() : '';
  return readAllPages<Product>(
    () => {
      let query = supabase.from('products').select('*').not('archived_at', 'is', null);
      if (safeSearch) query = query.or(`name.ilike.%${safeSearch}%,sku.ilike.%${safeSearch}%`);
      return query;
    },
    [
      { column: 'archived_at', ascending: false },
      { column: 'id', ascending: true },
    ],
    (row) => row.id,
    (row) => [row.archived_at ?? '', row.id],
  );
}

export async function archiveProduct(productId: string): Promise<Product> {
  const { data, error } = await supabase.rpc('archive_product', { p_product_id: productId });
  if (error) throw error;
  return data;
}

export async function restoreProduct(productId: string): Promise<Product> {
  const { data, error } = await supabase.rpc('restore_product', { p_product_id: productId });
  if (error) throw error;
  return data;
}

export async function deleteArchivedProduct(productId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_archived_product', { p_product_id: productId });
  if (error) throw error;
}

export async function listProductIdsWithOptions(): Promise<string[]> {
  const rows = await readAllPages<{ id: string; product_id: string }>(
    () => supabase.from('product_variants').select('id, product_id'),
    [{ column: 'id', ascending: true }],
    (row) => row.id,
    (row) => [row.id],
  );
  return [...new Set(rows.map((row) => row.product_id))];
}

/** What every product's sales take from stock, for working out which products have no stock of their own to count. Read only. */
export async function listStockSetupData(): Promise<{
  variants: Array<{ id: string; product_id: string; name: string; sort_order: number }>;
  stockUses: Array<{ product_id: string; variant_id: string | null; ingredient_product_id: string; quantity: number }>;
  drinkChoices: Array<{ product_id: string; variant_id: string; drink_product_id: string }>;
}> {
  const byId: PageSort[] = [{ column: 'id', ascending: true }];
  const [variants, stockUses, drinkChoices] = await Promise.all([
    readAllPages<{ id: string; product_id: string; name: string; sort_order: number }>(
      () => supabase.from('product_variants').select('id, product_id, name, sort_order'),
      byId,
      (row) => row.id,
      (row) => [row.id],
    ),
    readAllPages<{ id: string; product_id: string; variant_id: string | null; ingredient_product_id: string; quantity: number | string }>(
      () => supabase.from('product_stock_uses').select('id, product_id, variant_id, ingredient_product_id, quantity'),
      byId,
      (row) => row.id,
      (row) => [row.id],
    ),
    readAllPages<{ id: string; product_id: string; variant_id: string; drink_product_id: string }>(
      () => supabase.from('product_drink_choices').select('id, product_id, variant_id, drink_product_id'),
      byId,
      (row) => row.id,
      (row) => [row.id],
    ),
  ]);
  return { variants, stockUses: stockUses.map((row) => ({ ...row, quantity: Number(row.quantity) })), drinkChoices };
}
