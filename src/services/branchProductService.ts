import { formatCatalogPrice } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import { readAllPages } from '@/lib/postgrestPages';
import type { BranchProduct, BranchProductVariant } from '@/types/models';

export async function listBranchProducts(
  branchId: string,
  activeOnly = false,
): Promise<BranchProduct[]> {
  const rows = await readAllPages<BranchProduct>(
    () => {
      let query = supabase.from('branch_products').select('*').eq('branch_id', branchId);
      if (activeOnly) query = query.eq('is_active', true);
      return query;
    },
    [{ column: 'product_id', ascending: true }],
    (row) => row.product_id,
    (row) => [row.product_id],
  );
  return rows.map((row) => ({
    ...row,
    selling_price: Number(row.selling_price),
  }));
}

export async function configureBranchProducts(
  branchId: string,
  items: Array<{ product_id: string; selling_price: number; is_active: boolean }>,
): Promise<void> {
  const { error } = await supabase.rpc('configure_branch_products', {
    p_branch_id: branchId,
    p_items: items.map((item) => ({
      ...item,
      selling_price: formatCatalogPrice(item.selling_price),
    })),
  });
  if (error) throw error;
}

export async function listBranchProductVariants(
  branchId: string,
  productId: string,
): Promise<BranchProductVariant[]> {
  const { data, error } = await supabase
    .from('branch_product_variants')
    .select('*')
    .eq('branch_id', branchId)
    .eq('product_id', productId)
    .order('name');
  if (error) throw error;
  return (data ?? []).map((row) => ({
    ...row,
    selling_price: Number(row.selling_price),
  }));
}

export async function configureBranchProductVariants(
  branchId: string,
  productId: string,
  variants: Array<{ name: string; selling_price: number; is_active: boolean }>,
): Promise<void> {
  const { error } = await supabase.rpc('configure_branch_product_variants', {
    p_branch_id: branchId,
    p_product_id: productId,
    p_variants: variants.map((variant) => ({
      ...variant,
      selling_price: formatCatalogPrice(variant.selling_price),
    })),
  });
  if (error) throw error;
}

/** Every selling branch's base price for one product — used to pre-fill the Edit wizard's pricing step. */
export async function listProductBranchPrices(productId: string): Promise<BranchProduct[]> {
  const { data, error } = await supabase.from('branch_products').select('*').eq('product_id', productId);
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, selling_price: Number(row.selling_price) }));
}

/** Every selling branch's per-variant prices for one product — used to pre-fill the Edit wizard's pricing step. */
export async function listProductBranchVariantPrices(productId: string): Promise<BranchProductVariant[]> {
  const { data, error } = await supabase.from('branch_product_variants').select('*').eq('product_id', productId);
  if (error) throw error;
  return (data ?? []).map((row) => ({ ...row, selling_price: Number(row.selling_price) }));
}

/** Every option row of one branch (all products), for the Branch Catalogs price ranges. */
export async function listBranchVariantsForBranch(branchId: string): Promise<BranchProductVariant[]> {
  const rows = await readAllPages<BranchProductVariant>(
    () => supabase.from('branch_product_variants').select('*').eq('branch_id', branchId),
    [
      { column: 'product_id', ascending: true },
      { column: 'name', ascending: true },
      { column: 'id', ascending: true },
    ],
    (row) => row.id,
    (row) => [row.product_id, row.name, row.id],
  );
  return rows.map((row) => ({
    ...row,
    selling_price: Number(row.selling_price),
  }));
}
