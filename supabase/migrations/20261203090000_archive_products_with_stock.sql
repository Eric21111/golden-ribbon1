-- Archive products that still have stock.
--
-- Archiving never moves, wastes or deletes stock. Before this file, archive_product refused any
-- product with a balance. Now only a held return (stock awaiting return) blocks it, because a held
-- return can never be returned, sold or wasted once the product is archived.
--
-- Archived stock stays in the ledger and is still counted at End Shift. These guards keep that safe:
--   * build_shift_close_preview        archived stock is never returnable.
--   * populate_shift_close_baselines   archived products always close as keep_at_branch, so the older
--                                      close path cannot reserve a leftover that can never be returned.
--   * apply_leftover_return            archived stock is skipped instead of aborting the whole return.
--   * reject_archived_product_operation  End Shift may still book a count excess for archived stock.
--   * get_manager_dashboard_metrics    "Products in stock" excludes archived products.
--
-- Forward-only: no table or column changes, no data changes. Every patch raises if its anchor text is
-- missing, so a mismatch fails loudly. No explicit BEGIN/COMMIT: the Supabase CLI wraps this file in one
-- transaction, and a script run in the SQL Editor is one implicit transaction.

create or replace function public.archive_product(p_product_id uuid)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products%rowtype;
  v_names text;
  v_pending boolean;
begin
  if not public.is_main_branch_manager() then
    raise exception 'Unauthorized: Main Branch Manager access is required.' using errcode = '42501';
  end if;

  -- Same order as confirm_sale / void / transfer: inventory rows first, then the product.
  -- Product-first would deadlock with lock_branch_inventory_gate. Order by branch for a stable wait graph.
  perform 1
  from public.branch_inventory
  where product_id = p_product_id
  order by branch_id
  for update;

  select * into v_product
  from public.products
  where id = p_product_id
  for update;
  if not found then
    raise exception 'This product was already deleted or could not be found.' using errcode = 'P0002';
  end if;
  -- Repeated archive is the same product, not a second copy and not a status change.
  if v_product.archived_at is not null then
    return v_product;
  end if;

  select string_agg(distinct parent.name, ', ' order by parent.name)
  into v_names
  from (
    select p.name
    from public.product_stock_uses u
    join public.products p on p.id = u.product_id
    where u.ingredient_product_id = p_product_id
      and u.product_id <> p_product_id
      and p.archived_at is null
    union
    select p.name
    from public.product_drink_choices d
    join public.products p on p.id = d.product_id
    where d.drink_product_id = p_product_id
      and d.product_id <> p_product_id
      and p.archived_at is null
  ) parent;

  if v_names is not null then
    raise exception 'Cannot archive this product while other products still use it in a recipe: %.', v_names
      using errcode = '23503';
  end if;

  -- Stock on hand no longer blocks archiving. It is kept exactly as it is.
  -- A held return does block: it could never be returned once the product is archived.
  select string_agg(b.name, ', ' order by b.name)
  into v_names
  from public.branch_inventory i
  join public.branches b on b.id = i.branch_id
  where i.product_id = p_product_id
    and i.quantity_awaiting_return > 0;
  if v_names is not null then
    raise exception 'Cannot archive this product while a held return remains at %.', v_names
      using errcode = '23503';
  end if;

  select exists (
    select 1
    from public.stock_transfer_items i
    join public.stock_transfers t on t.id = i.stock_transfer_id
    where i.product_id = p_product_id
      and t.status in ('draft', 'pending_receipt')
    union all
    select 1
    from public.stock_return_items i
    join public.stock_returns t on t.id = i.stock_return_id
    where i.product_id = p_product_id
      and t.status in ('draft', 'in_transit')
    union all
    select 1
    from public.transfer_discrepancies d
    where d.product_id = p_product_id
      and d.status = 'open'
    union all
    select 1
    from public.return_discrepancies d
    where d.product_id = p_product_id
      and d.status = 'open'
  ) into v_pending;

  if v_pending then
    raise exception 'Cannot archive this product while a transfer, return, held return, or discrepancy is still open.'
      using errcode = '23503';
  end if;

  perform set_config('app.product_archive_rpc', 'on', true);
  update public.products
  set archived_at = now(),
      archived_by = auth.uid()
  where id = p_product_id
  returning * into v_product;
  perform set_config('app.product_archive_rpc', 'off', true);
  return v_product;
end;
$$;

revoke all on function public.archive_product(uuid) from public, anon;
grant execute on function public.archive_product(uuid) to authenticated;

comment on function public.archive_product(uuid) is
  'Main Branch Manager only. Hides a product without changing is_active, stock, recipes, or history. Stock on hand is kept as it is. Refuses while any branch has a held return, while another live product uses it, or while a transfer, return, or discrepancy is still open.';

do $patch$
declare
  def text;
begin
  -- 1. End Shift may book a count excess for archived stock (the close writes a positive adjustment
  --    tagged 'Shift close inventory reconciliation'). Without this the whole close would fail.
  def := pg_get_functiondef('public.reject_archived_product_operation()'::regprocedure);
  if position('Shift close inventory reconciliation' in def) = 0 then
    if def !~ 'new\.movement_type[[:space:]]*=[[:space:]]*''adjustment''[[:space:]]+and[[:space:]]+new\.quantity[[:space:]]*>[[:space:]]*0\)' then
      raise exception 'reject_archived_product_operation patch point was not found.';
    end if;
    def := regexp_replace(
      def,
      '(new\.movement_type[[:space:]]*=[[:space:]]*''adjustment''[[:space:]]+and[[:space:]]+new\.quantity[[:space:]]*>[[:space:]]*0)\)',
      '\1 and coalesce(new.notes, '''') <> ''Shift close inventory reconciliation'')'
    );
    if position('Shift close inventory reconciliation' in def) = 0 then
      raise exception 'reject_archived_product_operation patch did not apply.';
    end if;
    execute def;
  end if;

  -- 2. Archived stock can never be selected for return at End Shift.
  def := pg_get_functiondef('public.build_shift_close_preview(public.shifts)'::regprocedure);
  if def !~ 'p\.archived_at is null\)[[:space:]]+as[[:space:]]+returnable' then
    if def !~ 'and[[:space:]]+not[[:space:]]+p\.is_non_returnable\)[[:space:]]+as[[:space:]]+returnable' then
      raise exception 'build_shift_close_preview patch point was not found.';
    end if;
    def := regexp_replace(
      def,
      'and[[:space:]]+not[[:space:]]+p\.is_non_returnable\)[[:space:]]+as[[:space:]]+returnable',
      'and not p.is_non_returnable and p.archived_at is null) as returnable'
    );
    if def !~ 'p\.archived_at is null\)[[:space:]]+as[[:space:]]+returnable' then
      raise exception 'build_shift_close_preview patch did not apply.';
    end if;
    execute def;
  end if;

  -- 3. Archived products always close as keep_at_branch. A record_as_unsold policy would otherwise
  --    reserve the counted leftover as a held return that the archive trigger would never let anyone return.
  def := pg_get_functiondef('public.populate_shift_close_baselines(public.shifts)'::regprocedure);
  if position('p.archived_at' in def) = 0 then
    if def !~ 'p\.closing_stock_behavior,[[:space:]]+coalesce\(os\.opening_quantity' then
      raise exception 'populate_shift_close_baselines patch point was not found.';
    end if;
    def := regexp_replace(
      def,
      'p\.closing_stock_behavior,([[:space:]]+)coalesce\(os\.opening_quantity',
      'case when p.archived_at is not null then ''keep_at_branch''::public.closing_stock_behavior else p.closing_stock_behavior end,\1coalesce(os.opening_quantity'
    );
    if position('p.archived_at' in def) = 0 then
      raise exception 'populate_shift_close_baselines patch did not apply.';
    end if;
    execute def;
  end if;

  -- 4. The automatic leftover return skips archived stock instead of aborting on the archive trigger.
  def := pg_get_functiondef('public.apply_leftover_return(uuid,text,text)'::regprocedure);
  if position('p.archived_at' in def) = 0 then
    if def !~ 'and[[:space:]]+not[[:space:]]+p\.is_non_returnable[[:space:]]+and[[:space:]]+p\.inventory_mode[[:space:]]*=[[:space:]]*''piece_stock''' then
      raise exception 'apply_leftover_return patch point was not found.';
    end if;
    def := regexp_replace(
      def,
      'and[[:space:]]+not[[:space:]]+p\.is_non_returnable([[:space:]]+)and[[:space:]]+p\.inventory_mode[[:space:]]*=[[:space:]]*''piece_stock''',
      'and not p.is_non_returnable\1and p.archived_at is null\1and p.inventory_mode = ''piece_stock'''
    );
    if position('p.archived_at' in def) = 0 then
      raise exception 'apply_leftover_return patch did not apply.';
    end if;
    execute def;
  end if;

  -- 5. "Products in stock" on the manager dashboard does not count archived products.
  def := pg_get_functiondef('public.get_manager_dashboard_metrics()'::regprocedure);
  if position('archived_at' in def) = 0 then
    if def !~ 'from[[:space:]]+public\.branch_inventory[[:space:]]+where[[:space:]]+branch_id[[:space:]]*=[[:space:]]*v_branch[[:space:]]+and[[:space:]]+quantity_on_hand[[:space:]]*>[[:space:]]*0' then
      raise exception 'get_manager_dashboard_metrics patch point was not found.';
    end if;
    def := regexp_replace(
      def,
      'from[[:space:]]+public\.branch_inventory[[:space:]]+where[[:space:]]+branch_id[[:space:]]*=[[:space:]]*v_branch[[:space:]]+and[[:space:]]+quantity_on_hand[[:space:]]*>[[:space:]]*0',
      'from public.branch_inventory bi where bi.branch_id = v_branch and bi.quantity_on_hand > 0 and not exists (select 1 from public.products ap where ap.id = bi.product_id and ap.archived_at is not null)'
    );
    if position('archived_at' in def) = 0 then
      raise exception 'get_manager_dashboard_metrics patch did not apply.';
    end if;
    execute def;
  end if;
end
$patch$;
