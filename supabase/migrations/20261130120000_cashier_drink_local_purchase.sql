-- Cashier local purchase is drinks-only. A cashier may also create one universal
-- drink and record its first purchase at that cashier's own selling branch.
-- Managers keep the previous local-purchase catalog and RPC. Cashiers cannot
-- call create_complete_product. No historical balances are rewritten.
-- No explicit BEGIN/COMMIT: the Supabase CLI wraps this file in one transaction.

create table public.cashier_drink_creations (
  cashier_id uuid not null references public.profiles(id),
  idempotency_key text not null check (char_length(idempotency_key) between 16 and 100),
  branch_id uuid not null references public.branches(id),
  product_id uuid not null references public.products(id),
  purchase_reference_id uuid not null,
  product_name text not null,
  selling_price numeric(12,2) not null,
  quantity numeric(14,3) not null check (quantity > 0),
  created_at timestamptz not null default now(),
  primary key (cashier_id, idempotency_key)
);

comment on table public.cashier_drink_creations is
  'One row per cashier drink-creation request. A repeated key returns the same product and does not add stock again.';

alter table public.cashier_drink_creations enable row level security;
revoke all on table public.cashier_drink_creations from public, anon, authenticated;

-- The previous function returns bigint. Replacing it must drop that return type first.
drop function if exists public.list_cashier_local_purchase_catalog();

create function public.list_cashier_local_purchase_catalog()
returns table(
  product_id uuid,
  product_name text,
  product_sku text,
  quantity_on_hand numeric
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.name,
    p.sku,
    coalesce(i.quantity_on_hand, 0)
  from public.products p
  join public.branch_products bp
    on bp.product_id = p.id
   and bp.branch_id = public.current_user_branch_id()
   and bp.is_active
  left join public.branch_inventory i
    on i.product_id = p.id
   and i.branch_id = public.current_user_branch_id()
  where public.current_user_role() in ('cashier', 'manager')
    and p.is_active
    and p.archived_at is null
    and p.is_non_returnable
    and p.inventory_mode = 'piece_stock'
    and public.current_user_branch_id() is not null
    and (
      public.current_user_role() = 'manager'
      or p.product_category = 'drinks'
    )
  order by p.name, p.id;
$$;

revoke all on function public.list_cashier_local_purchase_catalog() from public, anon;
grant execute on function public.list_cashier_local_purchase_catalog() to authenticated;

comment on function public.list_cashier_local_purchase_catalog() is
  'Selling-branch non-returnable piece products for local purchase. Cashiers see drinks only. Managers keep the full eligible catalog. quantity_on_hand is the actual numeric balance.';

create or replace function public.record_branch_local_purchase(
  p_items jsonb,
  p_notes text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user public.profiles%rowtype;
  v_branch uuid;
  v_item record;
  v_product public.products%rowtype;
  v_qty numeric(14,3);
  v_ref uuid;
  v_existing uuid;
begin
  select * into v_user from public.profiles where id = auth.uid() and is_active for update;
  if not found or v_user.role not in ('cashier', 'manager') then
    raise exception 'Unauthorized: cashier or manager access required.' using errcode = '42501';
  end if;
  v_branch := v_user.branch_id;
  if v_branch is null then
    raise exception 'Branch assignment is required.' using errcode = '42501';
  end if;
  perform 1 from public.branches where id = v_branch and is_active and not is_main_branch;
  if not found then
    raise exception 'Local purchases are only for selling branches.' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 16 and 100 then
    raise exception 'Invalid confirmation key.' using errcode = '22023';
  end if;
  if length(coalesce(p_notes, '')) > 1000 then
    raise exception 'Notes too long (maximum 1000 characters).' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Select 1 to 100 products.' using errcode = '22023';
  end if;

  select m.reference_id into v_existing
  from public.inventory_movements m
  where m.branch_id = v_branch
    and m.movement_type = 'adjustment'
    and m.reference_type = 'local_purchase'
    and m.created_by = v_user.id
    and m.notes like ('idem:' || p_idempotency_key || '%')
  limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  if exists (
    select 1 from public.shifts s
    where s.branch_id = v_branch
      and s.status = 'closed'
      and (s.reconciliation_required or s.inventory_reconciliation_required)
  ) then
    raise exception 'Complete pending remittance before recording local purchases.'
      using errcode = '55000';
  end if;

  perform public.lock_branch_inventory_gate(v_branch);
  v_ref := gen_random_uuid();

  for v_item in
    select (value->>'product_id')::uuid as product_id, value->>'quantity' as quantity_text
    from jsonb_array_elements(p_items)
    order by value->>'product_id'
  loop
    select * into v_product from public.products where id = v_item.product_id for share;
    if not found or not v_product.is_active then
      raise exception 'Product is missing or inactive.' using errcode = '22023';
    end if;
    if v_product.inventory_mode is distinct from 'piece_stock' then
      raise exception
        'KG inventory is Main-tracked only. Local purchases and booth stock counts use piece stock — no automatic KG conversion.'
        using errcode = '22023';
    end if;
    if not v_product.is_non_returnable then
      raise exception '% is not marked non-returnable. Flag it in product settings before local purchase.',
        v_product.name using errcode = '22023';
    end if;
    if v_user.role = 'cashier' and v_product.product_category is distinct from 'drinks' then
      raise exception 'Local purchases are limited to drinks.' using errcode = '22023';
    end if;
    v_qty := public.parse_inventory_quantity(v_item.quantity_text, 'piece_stock', false);
    if v_user.role = 'cashier' then
      perform 1
      from public.branch_products bp
      where bp.branch_id = v_branch
        and bp.product_id = v_item.product_id
        and bp.is_active
      for share;
      if not found then
        raise exception 'This product is not enabled for sale at your branch.'
          using errcode = '22023';
      end if;
    else
      perform public.seed_branch_catalog(v_branch, v_item.product_id);
    end if;

    insert into public.branch_inventory(branch_id, product_id, quantity_on_hand)
    values (v_branch, v_item.product_id, v_qty)
    on conflict (branch_id, product_id) do update
    set quantity_on_hand = branch_inventory.quantity_on_hand + excluded.quantity_on_hand;

    insert into public.inventory_movements(
      branch_id, product_id, movement_type, quantity,
      reference_type, reference_id, created_by, notes
    ) values (
      v_branch, v_item.product_id, 'adjustment', v_qty,
      'local_purchase', v_ref, v_user.id,
      'idem:' || p_idempotency_key
        || case when nullif(trim(p_notes), '') is null then '' else ' | ' || trim(p_notes) end
    );
  end loop;

  return v_ref;
end;
$$;

comment on function public.record_branch_local_purchase(jsonb, text, text) is
  'Records a selling-branch local purchase. Cashiers may include drinks already enabled at their own branch. A cashier purchase does not create or reactivate a branch assignment. Managers keep the previous eligible products and catalog seeding. The branch comes from the signed-in profile.';

create function public.create_cashier_drink_purchase(
  p_name text,
  p_selling_price text,
  p_quantity text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user public.profiles%rowtype;
  v_branch uuid;
  v_name text;
  v_price numeric(12,2);
  v_qty numeric(14,3);
  v_base text;
  v_sku text;
  v_suffix text;
  v_attempt integer := 0;
  v_constraint text;
  v_product public.products%rowtype;
  v_existing public.cashier_drink_creations%rowtype;
  v_ref uuid;
begin
  select * into v_user from public.profiles where id = auth.uid() and is_active for update;
  if not found or v_user.role is distinct from 'cashier' then
    raise exception 'Unauthorized: cashier access is required.' using errcode = '42501';
  end if;
  v_branch := v_user.branch_id;
  if v_branch is null then
    raise exception 'Branch assignment is required.' using errcode = '42501';
  end if;
  perform 1 from public.branches where id = v_branch and is_active and not is_main_branch;
  if not found then
    raise exception 'New drinks can only be created for an active selling branch.' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 16 and 100 then
    raise exception 'Invalid confirmation key.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_user.id::text || ':' || p_idempotency_key));
  select * into v_existing
  from public.cashier_drink_creations
  where cashier_id = v_user.id
    and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.branch_id is distinct from v_branch then
      raise exception 'This drink was created for another branch. It was not added to your current branch.'
        using errcode = '22023';
    end if;
    v_name := trim(coalesce(p_name, ''));
    if coalesce(p_selling_price, '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
      raise exception 'Enter a valid selling price.' using errcode = '22023';
    end if;
    v_price := p_selling_price::numeric;
    v_qty := public.parse_inventory_quantity(p_quantity, 'piece_stock', false);
    if lower(v_name) is distinct from lower(v_existing.product_name)
       or v_price is distinct from v_existing.selling_price
       or v_qty is distinct from v_existing.quantity then
      raise exception 'This confirmation key was already used for a different drink purchase.'
        using errcode = '22023';
    end if;
    return v_existing.product_id;
  end if;

  if exists (
    select 1 from public.shifts s
    where s.branch_id = v_branch
      and s.status = 'closed'
      and (s.reconciliation_required or s.inventory_reconciliation_required)
  ) then
    raise exception 'Complete pending remittance before recording local purchases.'
      using errcode = '55000';
  end if;

  v_name := trim(coalesce(p_name, ''));
  if char_length(v_name) not between 2 and 120 then
    raise exception 'Product name must be 2 to 120 characters.' using errcode = '22023';
  end if;
  if coalesce(p_selling_price, '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
    raise exception 'Enter a valid selling price.' using errcode = '22023';
  end if;
  v_price := p_selling_price::numeric;
  if v_price <= 0 then
    raise exception 'Enter a selling price greater than zero.' using errcode = '22023';
  end if;
  v_qty := public.parse_inventory_quantity(p_quantity, 'piece_stock', false);

  perform pg_advisory_xact_lock(hashtext('cashier-drink-name:' || lower(v_name)));
  if exists (select 1 from public.products where lower(trim(name)) = lower(v_name)) then
    raise exception 'A product with this name already exists.' using errcode = '23505';
  end if;

  v_base := upper(v_name);
  v_base := regexp_replace(v_base, '[^A-Z0-9]+', '-', 'g');
  v_base := regexp_replace(v_base, '^-+|-+$', '', 'g');
  v_base := regexp_replace(v_base, '-{2,}', '-', 'g');
  v_base := left(coalesce(nullif(v_base, ''), 'ITEM'), 40);
  if char_length(v_base) < 2 then
    v_base := left(v_base || 'X', 40);
  end if;
  perform pg_advisory_xact_lock(hashtext('cashier-drink-sku:' || v_base));

  loop
    v_attempt := v_attempt + 1;
    if v_attempt > 10000 then
      raise exception 'A unique SKU could not be reserved for this drink.' using errcode = '23505';
    end if;
    if v_attempt = 1 then
      v_sku := v_base;
    else
      v_suffix := '-' || v_attempt::text;
      v_sku := left(v_base, greatest(2, 40 - char_length(v_suffix))) || v_suffix;
    end if;

    begin
      insert into public.products(
        name, sku, selling_price, is_active, inventory_mode, closing_stock_behavior,
        sell_in_pos, is_non_returnable, product_category, stock_unit_code
      ) values (
        v_name, v_sku, v_price, true, 'piece_stock', 'keep_at_branch',
        true, true, 'drinks', 'piece'
      )
      returning * into v_product;
      exit;
    exception
      when unique_violation then
        get stacked diagnostics v_constraint = constraint_name;
        if v_constraint = 'products_name_unique_ci' then
          raise exception 'A product with this name already exists.' using errcode = '23505';
        end if;
    end;
  end loop;

  perform public.lock_branch_inventory_gate(v_branch);
  v_ref := gen_random_uuid();

  insert into public.branch_products(branch_id, product_id, selling_price, is_active)
  values (v_branch, v_product.id, v_price, true);

  insert into public.branch_inventory(branch_id, product_id, quantity_on_hand)
  values (v_branch, v_product.id, v_qty);

  insert into public.inventory_movements(
    branch_id, product_id, movement_type, quantity,
    reference_type, reference_id, created_by, notes
  ) values (
    v_branch, v_product.id, 'adjustment', v_qty,
    'local_purchase', v_ref, v_user.id,
    'idem:' || p_idempotency_key
  );

  insert into public.cashier_drink_creations(
    cashier_id, idempotency_key, branch_id, product_id, purchase_reference_id,
    product_name, selling_price, quantity
  ) values (
    v_user.id, p_idempotency_key, v_branch, v_product.id, v_ref,
    v_name, v_price, v_qty
  );

  return v_product.id;
end;
$$;

revoke all on function public.create_cashier_drink_purchase(text, text, text, text) from public, anon;
grant execute on function public.create_cashier_drink_purchase(text, text, text, text) to authenticated;

comment on function public.create_cashier_drink_purchase(text, text, text, text) is
  'Creates one universal drink and its first local purchase for the signed-in cashier''s selling branch. Category, piece stock, keep-at-branch, sellable, active, and SKU are fixed. The same key and payload at that same branch returns the original product. A different branch or payload for that key is rejected and creates nothing.';
