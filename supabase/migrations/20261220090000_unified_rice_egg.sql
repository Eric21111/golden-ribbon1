-- Keep stock, movements and past receipts on their original IDs. New sales use
-- priced options on the two existing inventory supplies. Reconcile old counts
-- with the normal stock-adjustment workflow before scheduling this cutover.
begin;
set local lock_timeout = '5s';
do $cutover$
declare
  rice uuid := 'fe8fd635-afd0-4640-9fb9-41e1329ac580';
  egg uuid := '9f0a71bf-3eaf-4edb-9a98-18177461f270';
  extra_rice uuid := 'd32a5031-4258-4ebc-a012-05524db2e9e1';
  extra_egg uuid := '82667279-eac5-45de-94cb-7e8974a42f0a';
  boiled uuid := '6bfe9edd-bab8-4435-80bf-2c9584a8d004';
  fried uuid := '38826eda-7696-4236-a3b3-37c4f1922613';
  legacy uuid[] := array[extra_rice,extra_egg,boiled,fried];
  catalog uuid[] := legacy || array[rice,egg];
  option record;
  new_variant uuid;
begin
  if not exists (select from public.products where id=any(catalog)) then return; end if;
  lock table public.products, public.product_variants, public.branch_products,
    public.branch_product_variants, public.product_stock_uses, public.branch_inventory,
    public.shifts, public.stock_transfers, public.stock_returns,
    public.stock_transfer_items, public.stock_return_items,
    public.transfer_discrepancies, public.return_discrepancies in share row exclusive mode;
  if (select count(*) from public.products where id=any(catalog) and archived_at is null
      and is_active and inventory_mode='piece_stock' and coalesce(stock_unit_code,'piece')='piece') <> 6 then
    raise exception 'Rice/Egg catalog or units changed. Review before cutover.';
  end if;
  if exists(select from public.branch_inventory where product_id=any(legacy)
      and (quantity_on_hand<>0 or quantity_awaiting_return<>0)) then
    raise exception 'Reconcile legacy Rice/Egg balances per branch against physical counts first.';
  end if;
  if exists(select from public.shifts where status='open')
    or exists(select from public.stock_transfer_items i join public.stock_transfers t on t.id=i.stock_transfer_id
      where i.product_id=any(catalog) and t.status in ('draft','pending_receipt'))
    or exists(select from public.stock_return_items i join public.stock_returns r on r.id=i.stock_return_id
      where i.product_id=any(catalog) and r.status in ('draft','in_transit'))
    or exists(select from public.transfer_discrepancies where product_id=any(catalog) and status='open')
    or exists(select from public.return_discrepancies where product_id=any(catalog) and status='open') then
    raise exception 'Complete open shifts and pending Rice/Egg stock work before cutover.';
  end if;
  if exists(select from public.product_drink_choices where product_id=any(catalog) or drink_product_id=any(legacy))
    or exists(select from public.product_variants where product_id=any(catalog) and is_active
      and not ((product_id in (boiled,fried) and name='No rice') or (product_id=extra_egg and name in ('Boiled Egg','Fried Egg'))))
    or exists(select from public.product_stock_uses where product_id=any(catalog)
      and (quantity<>1 or ingredient_product_id<>all(catalog))) then
    raise exception 'Catalog options or recipes changed; review before cutover.';
  end if;

  -- Capture branch prices and availability before enabling the shared products.
  create temporary table rice_egg_options on commit drop as
    select * from (values
      (rice,rice,null::text,'Regular Rice',0),(rice,extra_rice,null,'Extra Rice',1),
      (egg,egg,null,'Regular Egg',0),(egg,boiled,'No rice','Boiled Egg',1),
      (egg,fried,'No rice','Fried Egg',2),(egg,extra_egg,'Boiled Egg','Extra Boiled Egg',3),
      (egg,extra_egg,'Fried Egg','Extra Fried Egg',4)
    ) m(target,source,old_name,new_name,position);
  if exists (
    select from rice_egg_options m
    where public.pos_effective_stock_lines(m.source,m.old_name) is distinct from
      jsonb_build_array(jsonb_build_object('quantity',1,'ingredient_product_id',
        case when m.source=extra_rice then rice
             when m.source=extra_egg and m.old_name='Boiled Egg' then boiled
             when m.source=extra_egg then egg else m.source end))
  ) then
    raise exception 'Preparation recipes differ from the reviewed one-serving mappings.';
  end if;
  create temporary table rice_egg_branch_prices on commit drop as
    select m.target,b.branch_id,m.new_name,coalesce(v.selling_price,b.selling_price) price,
      b.is_active and (m.old_name is null or coalesce(v.is_active,false)) enabled
    from rice_egg_options m join public.branch_products b on b.product_id=m.source
    left join public.branch_product_variants v on v.product_id=b.product_id and v.branch_id=b.branch_id and v.name=m.old_name;
  update public.products set sell_in_pos=true where id in (rice,egg);
  insert into public.branch_products(branch_id,product_id,selling_price,is_active)
    select b.branch_id,b.target,p.selling_price,bool_or(b.enabled)
    from rice_egg_branch_prices b join public.products p on p.id=b.target group by b.branch_id,b.target,p.selling_price
    on conflict(branch_id,product_id) do update set is_active=excluded.is_active;
  for option in select m.*,case when m.old_name is null then p.selling_price else v.default_price end price
    from rice_egg_options m join public.products p on p.id=m.source
    left join public.product_variants v on v.product_id=m.source and v.name=m.old_name and v.is_active
    order by m.position loop
    insert into public.product_variants(product_id,name,default_price,sort_order)
      values(option.target,option.new_name,option.price,option.position) returning id into new_variant;
    insert into public.product_stock_uses(product_id,variant_id,ingredient_product_id,quantity)
      values(option.target,new_variant,option.target,1);
  end loop;
  insert into public.branch_product_variants(branch_id,product_id,name,selling_price,is_active)
    select branch_id,target,new_name,price,enabled from rice_egg_branch_prices;
  -- If two ingredient rows would collapse into one, abort for recipe review.
  update public.product_stock_uses set ingredient_product_id=case when ingredient_product_id=extra_rice then rice else egg end
    where ingredient_product_id=any(legacy) and product_id<>all(catalog);
  perform set_config('app.product_archive_rpc','on',true);
  update public.products set archived_at=now(),is_active=false,sell_in_pos=false where id=any(legacy);
  perform set_config('app.product_archive_rpc','off',true);
end
$cutover$;
commit;

