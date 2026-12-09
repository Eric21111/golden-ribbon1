import { productSearchText } from '@/features/products/listFilters';
import type { InventoryItem, ProfileWithBranch, Shift } from '@/types/models';

/** Shift branch wins. Profile branch is only a fallback before a shift exists. */
export function authoritativePosBranchId(
  shift: Pick<Shift, 'branch_id'> | null | undefined,
  profile: Pick<ProfileWithBranch, 'branch_id' | 'branch'> | null | undefined,
): string | null {
  if (shift?.branch_id) return shift.branch_id;
  return profile?.branch_id ?? profile?.branch?.id ?? null;
}

/**
 * Old POS gate merged every active product with RLS-hidden balances as qty 0.
 * That looks like "all out of stock" even when the branch has inventory.
 * POS may open when any active product actually has quantity_on_hand > 0.
 */
export function mergeCatalogWithBalances(
  products: Array<InventoryItem['product']>,
  balances: Array<{ product_id: string; quantity_on_hand: number }>,
  branch: InventoryItem['branch'],
): InventoryItem[] {
  const qty = new Map(balances.map((row) => [row.product_id, row.quantity_on_hand]));
  return products.map((product) => ({
    branch,
    product,
    quantity_on_hand: qty.get(product.id) ?? 0,
    updated_at: null,
  }));
}

export function isOutOfStock(item: InventoryItem): boolean {
  return item.quantity_on_hand <= 0;
}

/**
 * POS list: cannot be sold right now. The product itself is out, or every one of its options is out or unavailable.
 * Follows the server's sellable quantity, not the cart, so rows do not change as the cart fills.
 */
export function isPosItemOutOfStock(item: InventoryItem): boolean {
  if (isOutOfStock(item)) return true;
  const options = item.variants ?? [];
  return options.length > 0 && options.every((variant) => variant.unavailable === true || variant.sellable_quantity === 0);
}

/** The POS stock filter (funnel button). "In stock" is the default. */
export type PosStockFilter = 'in_stock' | 'out' | 'all';
export const POS_STOCK_FILTER_OPTIONS: Array<{ label: string; value: PosStockFilter }> = [
  { label: 'In stock', value: 'in_stock' },
  { label: 'Out of stock', value: 'out' },
  { label: 'All products', value: 'all' },
];

/**
 * The stock filter means the same with or without a search. In stock (default): in-stock only. Out of stock: only those.
 * All products: both. Search matches name, SKU or category inside the chosen filter. Out of stock always sorts last.
 * (While searching "In stock", the screen says how many out-of-stock matches the filter hides: hiddenOutOfStockMatches.)
 */
export function filterPosInventory(items: InventoryItem[], search: string, stock: PosStockFilter = 'in_stock'): InventoryItem[] {
  const term = search.trim().toLowerCase();
  const matched = items.filter((item) => {
    if (term && !productSearchText(item.product).includes(term)) return false;
    const out = isPosItemOutOfStock(item);
    if (stock === 'out') return out;
    if (stock === 'in_stock') return !out;
    return true;
  });

  return [...matched].sort((a, b) => {
    const aOut = isPosItemOutOfStock(a) ? 1 : 0;
    const bOut = isPosItemOutOfStock(b) ? 1 : 0;
    if (aOut !== bOut) return aOut - bOut;
    return a.product.name.localeCompare(b.product.name);
  });
}

/** How many out-of-stock products match a search that the "In stock" filter is hiding (0 with no search). */
export function hiddenOutOfStockMatches(items: InventoryItem[], search: string): number {
  const term = search.trim().toLowerCase();
  if (!term) return 0;
  return items.filter((item) => isPosItemOutOfStock(item) && productSearchText(item.product).includes(term)).length;
}

export function outOfStockProductNames(items: InventoryItem[]): string[] {
  return items.filter(isOutOfStock).map((item) => item.product.name);
}

export function hasSellableStock(items: InventoryItem[]): boolean {
  return items.some((item) => !isOutOfStock(item));
}

export function formatOutOfStockWarning(names: string[], limit = 15): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, limit);
  const extra = names.length - shown.length;
  const list = shown.join('\n');
  return extra > 0 ? `${list}\n…and ${extra} more` : list;
}
