begin;

create table public.inventory_write_receipts (
  operation text not null check (operation in ('opening_stock','local_purchase')),
  actor_id uuid not null,
  branch_id uuid not null,
  request_key text not null check (length(request_key) between 16 and 100),
  payload jsonb not null,
  result_id uuid not null,
  primary key(operation,actor_id,branch_id,request_key)
);
alter table public.inventory_write_receipts enable row level security;
revoke all on public.inventory_write_receipts from public, anon, authenticated;

create function public.inventory_write_payload(p_items jsonb,p_notes text)
returns jsonb language plpgsql set search_path='' as $$
declare items jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Select at least one product.' using errcode='22023';
  end if;
  if jsonb_array_length(p_items)=0 or exists (
    select 1 from jsonb_array_elements(p_items) item
    where item->>'product_id' is null or coalesce(item->>'quantity','') !~ '^[0-9]{1,6}([.][0-9]{1,3})?$'
  ) then raise exception 'Invalid stock quantity or product.' using errcode='22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) item group by (item->>'product_id')::uuid having count(*)>1) then
    raise exception 'Each product may appear only once.' using errcode='22023';
  end if;
  select jsonb_agg(jsonb_build_object('product_id',(item->>'product_id')::uuid,
    'quantity',(item->>'quantity')::numeric) order by (item->>'product_id')::uuid)
    into items from jsonb_array_elements(p_items) item;
  return jsonb_build_object('items',items,'notes',nullif(btrim(p_notes),''));
end $$;
revoke all on function public.inventory_write_payload(jsonb,text) from public,anon,authenticated;

create function public.replay_inventory_write(p_operation text,p_actor uuid,p_branch uuid,p_key text,p_payload jsonb)
returns uuid language plpgsql set search_path='' as $$
declare prior public.inventory_write_receipts%rowtype;
begin
  select * into strict prior from public.inventory_write_receipts
    where operation=p_operation and actor_id=p_actor and branch_id=p_branch and request_key=p_key;
  if prior.payload is distinct from p_payload then
    raise exception 'Confirmation details changed. Review the saved transaction.' using errcode='22023';
  end if;
  return prior.result_id;
end $$;
revoke all on function public.replay_inventory_write(text,uuid,uuid,text,jsonb) from public,anon,authenticated;

alter function public.initialize_main_branch_inventory(jsonb,text) rename to apply_main_inventory_opening;
revoke all on function public.apply_main_inventory_opening(jsonb,text) from public,anon,authenticated;

create function public.initialize_main_branch_inventory(p_items jsonb,p_notes text default null,p_idempotency_key text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  main_id uuid;
  request jsonb;
  receipt uuid := gen_random_uuid();
begin
  if not public.is_main_branch_manager() then
    raise exception 'Unauthorized: Main Branch Manager access is required.' using errcode='42501';
  end if;
  select id into strict main_id from public.branches where is_main_branch and is_active for update;
  if p_idempotency_key is null then
    -- Old APKs can safely initialize a never-opened product once. Every subsequent
    -- attempt requires a keyed client, including when the current balance is zero.
    if exists (select 1 from public.inventory_movements m join jsonb_array_elements(p_items) item
      on m.product_id=(item->>'product_id')::uuid where m.branch_id=main_id and m.movement_type='opening_stock') then
      raise exception 'Update the app before adding opening stock again.' using errcode='22023';
    end if;
  else
    if length(p_idempotency_key) not between 16 and 100 then
      raise exception 'Invalid confirmation key.' using errcode='22023';
    end if;
    request := public.inventory_write_payload(p_items,p_notes);
    if exists(select 1 from public.inventory_write_receipts where operation='opening_stock'
      and actor_id=actor and branch_id=main_id and request_key=p_idempotency_key) then
      return public.replay_inventory_write('opening_stock',actor,main_id,p_idempotency_key,request);
    end if;
  end if;
  perform public.apply_main_inventory_opening(p_items,p_notes);
  if p_idempotency_key is not null then
    insert into public.inventory_write_receipts(operation,actor_id,branch_id,request_key,payload,result_id)
    values('opening_stock',actor,main_id,p_idempotency_key,request,receipt);
  end if;
  return receipt;
end $$;
revoke all on function public.initialize_main_branch_inventory(jsonb,text,text) from public,anon;
grant execute on function public.initialize_main_branch_inventory(jsonb,text,text) to authenticated;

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
  v_request jsonb;
  v_legacy_refs uuid[];
  v_legacy_items jsonb;
  v_notes_match boolean;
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

  v_request := public.inventory_write_payload(p_items,p_notes);
  select result_id into v_existing from public.inventory_write_receipts
    where operation='local_purchase' and actor_id=v_user.id and branch_id=v_branch and request_key=p_idempotency_key;
  if found then
    return public.replay_inventory_write('local_purchase',v_user.id,v_branch,p_idempotency_key,v_request);
  end if;

  -- Pre-upgrade purchases stored the exact key and optional note in the movement text.
  -- Legacy keys containing the delimiter cannot be decoded unambiguously.
  if position(' | ' in p_idempotency_key)>0 then
    raise exception 'Ambiguous confirmation key. Review purchase history.' using errcode='22023';
  end if;
  select array_agg(distinct reference_id) into v_legacy_refs
  from public.inventory_movements
  where branch_id=v_branch and created_by=v_user.id and reference_type='local_purchase'
    and split_part(notes,' | ',1)='idem:' || p_idempotency_key;
  if cardinality(v_legacy_refs)>0 then
    select jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity) order by product_id),
           bool_and(notes=('idem:' || p_idempotency_key || coalesce(' | ' || nullif(btrim(p_notes),''),'')))
      into v_legacy_items,v_notes_match
    from public.inventory_movements
    where reference_id=any(v_legacy_refs) and reference_type='local_purchase' and branch_id=v_branch and created_by=v_user.id;
    if cardinality(v_legacy_refs)<>1 or v_legacy_items is distinct from v_request->'items' or v_notes_match is not true then
      raise exception 'Confirmation details changed. Review purchase history.' using errcode='22023';
    end if;
    return v_legacy_refs[1];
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

  insert into public.inventory_write_receipts(operation,actor_id,branch_id,request_key,payload,result_id)
  values('local_purchase',v_user.id,v_branch,p_idempotency_key,v_request,v_ref);
  return v_ref;
end;
$$;


-- Preserve the installed definitions (including later catalog/quantity patches).
-- Receipt takes the same cashier lock as checkout before locking the selling branch.
-- A transfer and a leftover return both acquire the selling branch before Main.
do $locks$
declare
  target regprocedure;
  definition text;
  anchor text;
  replacement text;
begin
  foreach target in array array[
    'public.confirm_shipment_arrival(uuid,text)'::regprocedure,
    'public.report_shipment_issue(uuid,jsonb,text,text)'::regprocedure,
    'public.send_stock_transfer(uuid,jsonb,text,text)'::regprocedure,
    'public.create_stock_return(jsonb,text,text)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if target = 'public.send_stock_transfer(uuid,jsonb,text,text)'::regprocedure then
      anchor := 'perform public.lock_branch_inventory_gate(v_from_branch_id);';
      replacement := 'perform 1 from public.branches where id=p_to_branch_id and is_active and not is_main_branch for update;
  if not found then raise exception ''Destination branch is unavailable.'' using errcode=''22023''; end if;
  ' || anchor;
    elsif target = 'public.create_stock_return(jsonb,text,text)'::regprocedure then
      -- Transfer notifications reference cashier profiles. Serialize cashier writes
      -- without blocking the foreign key's KEY SHARE lock.
      definition := replace(definition, chr(13), '');
      anchor := 'role in (''manager'', ''cashier'')' || chr(10) || '  for update;';
      replacement := 'role in (''manager'', ''cashier'')' || chr(10) || '  for no key update;';
    else
      anchor := 'select * into v_user from public.profiles where id = v_user_id and is_active;';
      replacement := 'select * into v_user from public.profiles where id = v_user_id and is_active for update;';
    end if;
    if position(anchor in definition)=0 then raise exception 'Unexpected lock definition for %',target; end if;
    execute replace(definition,anchor,replacement);
  end loop;
end $locks$;
commit;
