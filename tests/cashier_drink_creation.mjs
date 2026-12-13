// Phase 1: drinks-only cashier local purchase, and one universal drink created
// only for the signed-in cashier's selling branch. Isolated database. No UI.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key, email text);
  create function auth.uid() returns uuid language sql as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema public, auth to authenticated;
  grant execute on function auth.uid() to authenticated;
`);
for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
  await db.exec(
    readFileSync(`supabase/migrations/${file}`, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/create extension if not exists pgcrypto;/g, ''),
  );
}

const id = (n) => `30120000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1);
const mainMgr = id(2);
const sellingMgr = id(3);
const cashier = id(4);
const otherCashier = id(5);
const inactive = id(6);
const main = id(10);
const sm1 = id(11);
const sm2 = id(12);
const water = id(20);
const snack = id(21);
const otherDrink = id(22);

await db.exec(`
  insert into auth.users(id, email) values
    ('${owner}','owner@test'),('${mainMgr}','main@test'),('${sellingMgr}','sell@test'),
    ('${cashier}','cashier@test'),('${otherCashier}','other@test'),('${inactive}','inactive@test');
  insert into public.branches(id,name,code,is_main_branch,is_active) values
    ('${main}','Main','MAIN',true,true),
    ('${sm1}','SM 1','SM1',false,true),
    ('${sm2}','SM 2','SM2',false,true);
  insert into public.profiles(id,full_name,role,branch_id,is_active) values
    ('${owner}','Owner','owner',null,true),
    ('${mainMgr}','Main Manager','manager','${main}',true),
    ('${sellingMgr}','Selling Manager','manager','${sm1}',true),
    ('${cashier}','Cashier','cashier','${sm1}',true),
    ('${otherCashier}','Other Cashier','cashier','${sm2}',true),
    ('${inactive}','Inactive Cashier','cashier','${sm1}',false);
  insert into public.products(id,name,sku,selling_price,is_active,inventory_mode,closing_stock_behavior,is_non_returnable,product_category,sell_in_pos) values
    ('${water}','Bottled Water','WATER',20,true,'piece_stock','keep_at_branch',true,'drinks',true),
    ('${snack}','Cheesestick','CHEESE',30,true,'piece_stock','keep_at_branch',true,'snacks',true),
    ('${otherDrink}','Existing Cola','COLA',40,true,'piece_stock','keep_at_branch',true,'drinks',true);
  insert into public.branch_products(branch_id,product_id,selling_price,is_active) values
    ('${sm1}','${water}',20,true),('${sm2}','${water}',20,true),
    ('${sm1}','${snack}',30,true),
    ('${sm2}','${otherDrink}',40,true);
  insert into public.branch_inventory(branch_id,product_id,quantity_on_hand) values
    ('${main}','${water}',100),('${sm1}','${water}',10),('${sm2}','${water}',8),
    ('${main}','${snack}',50),('${sm1}','${snack}',4),
    ('${sm2}','${otherDrink}',6);
`);

const asUser = async (userId, work) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await work();
  } finally {
    await db.exec('reset role');
  }
};
const stock = async (branch, product) => Number((await db.query(
  'select quantity_on_hand q from public.branch_inventory where branch_id=$1 and product_id=$2',
  [branch, product],
)).rows[0]?.q ?? 0);
const catalogNames = async (userId) => (await asUser(userId, () => db.query(
  'select product_name from public.list_cashier_local_purchase_catalog() order by product_name',
))).rows.map((row) => row.product_name);
const createDrink = (userId, name, price, quantity, key) => asUser(userId, () => db.query(
  'select public.create_cashier_drink_purchase($1,$2,$3,$4) id',
  [name, price, quantity, key],
));

let passed = 0;
const check = (name) => {
  passed += 1;
  console.log(`ok ${passed}. ${name}`);
};

assert.deepEqual(await catalogNames(cashier), ['Bottled Water']);
assert.deepEqual(await catalogNames(sellingMgr), ['Bottled Water', 'Cheesestick']);
check('cashier catalog is drinks only; a selling manager still sees the snack');

const catalogStock = async () => (await asUser(cashier, () => db.query(
  'select product_name, quantity_on_hand from public.list_cashier_local_purchase_catalog() order by product_name, product_id',
))).rows;
for (const [balance, expected] of [[0.5, 0.5], [10.5, 10.5], [24, 24]]) {
  await db.exec(`update public.branch_inventory set quantity_on_hand = ${balance} where branch_id = '${sm1}' and product_id = '${water}'`);
  const row = (await catalogStock()).find((item) => item.product_name === 'Bottled Water');
  assert.equal(Number(row.quantity_on_hand), expected);
}
await db.exec(`update public.branch_inventory set quantity_on_hand = 10 where branch_id = '${sm1}' and product_id = '${water}'`);
const resultType = (await db.query(`
  select pg_get_function_result(p.oid) as result_type
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'list_cashier_local_purchase_catalog'
`)).rows[0].result_type;
assert.equal(
  resultType,
  'TABLE(product_id uuid, product_name text, product_sku text, quantity_on_hand numeric)',
);
check('local purchase stock shows 0.5, 10.5, and whole balances');

await asUser(cashier, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: water, quantity: '2' }]), 'phase1-buy-water-00001'],
));
assert.equal(await stock(sm1, water), 12);
assert.equal(await stock(main, water), 100);
assert.equal(await stock(sm2, water), 8);
await assert.rejects(asUser(cashier, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: water, quantity: '9' }]), 'phase1-buy-water-00001'],
)), /Confirmation details changed/i);
assert.equal(await stock(sm1, water), 12, 'the same purchase key does not add stock twice');
check('existing drink purchase stays on the cashier branch and is idempotent');

await assert.rejects(
  asUser(cashier, () => db.query(
    'select public.record_branch_local_purchase($1::jsonb,null,$2)',
    [JSON.stringify([{ product_id: snack, quantity: '1' }]), 'phase1-buy-snack-00001'],
  )),
  /limited to drinks/i,
);
assert.equal(await stock(sm1, snack), 4);
await asUser(sellingMgr, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: snack, quantity: '1' }]), 'phase1-mgr-snack-00001'],
));
assert.equal(await stock(sm1, snack), 5);
check('a cashier snack purchase is rejected; the selling manager can still record it');

const created = (await createDrink(cashier, '  Iced Tea  ', '35.50', '4', 'phase1-create-iced-0001')).rows[0].id;
const product = (await db.query('select * from public.products where id=$1', [created])).rows[0];
assert.equal(product.name, 'Iced Tea');
assert.equal(product.sku, 'ICED-TEA');
assert.equal(product.product_category, 'drinks');
assert.equal(product.inventory_mode, 'piece_stock');
assert.equal(product.closing_stock_behavior, 'keep_at_branch');
assert.equal(product.sell_in_pos, true);
assert.equal(product.is_active, true);
assert.equal(product.is_non_returnable, true);
assert.equal(product.stock_unit_code, 'piece');
assert.equal(Number(product.selling_price), 35.5);
const assignments = (await db.query('select branch_id, selling_price from public.branch_products where product_id=$1', [created])).rows;
assert.deepEqual(assignments.map((row) => row.branch_id), [sm1]);
assert.equal(Number(assignments[0].selling_price), 35.5);
assert.equal(await stock(sm1, created), 4);
assert.equal(await stock(main, created), 0);
assert.equal(await stock(sm2, created), 0);
const movement = (await db.query(
  `select movement_type, reference_type, quantity, created_by from public.inventory_movements where product_id=$1`,
  [created],
)).rows;
assert.equal(movement.length, 1);
assert.equal(movement[0].movement_type, 'adjustment');
assert.equal(movement[0].reference_type, 'local_purchase');
assert.equal(Number(movement[0].quantity), 4);
assert.equal(movement[0].created_by, cashier);
const visibleToManager = (await asUser(mainMgr, () => db.query(
  'select id from public.products where id=$1',
  [created],
))).rows;
assert.equal(visibleToManager.length, 1);
assert.ok((await catalogNames(cashier)).includes('Iced Tea'));
assert.equal((await catalogNames(otherCashier)).includes('Iced Tea'), false);
await asUser(cashier, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: created, quantity: '2' }]), 'phase1-restock-iced-0001'],
));
assert.equal(await stock(sm1, created), 6);
assert.equal(await stock(main, created), 0);
assert.equal(await stock(sm2, created), 0);
const creation = (await db.query(
  'select cashier_id, branch_id, created_at from public.cashier_drink_creations where product_id=$1',
  [created],
)).rows[0];
assert.equal(creation.cashier_id, cashier);
assert.equal(creation.branch_id, sm1);
assert.ok(creation.created_at);
const movementActor = (await db.query(
  'select created_by, created_at from public.inventory_movements where product_id=$1',
  [created],
)).rows[0];
assert.equal(movementActor.created_by, cashier);
assert.ok(movementActor.created_at);
check('new drink is universal, sellable only at the originating branch, and can be restocked there');

const retried = (await createDrink(cashier, '  iced tea  ', '35.5', '4.000', 'phase1-create-iced-0001')).rows[0].id;
assert.equal(retried, created);
assert.equal(await stock(sm1, created), 6);
assert.equal((await db.query('select count(*)::int n from public.products where lower(name)=$1', ['iced tea'])).rows[0].n, 1);
for (const [name, price, quantity] of [
  ['Lemon Tea', '35.50', '4'],
  ['Iced Tea', '99', '4'],
  ['Iced Tea', '35.50', '20'],
]) {
  await assert.rejects(
    createDrink(cashier, name, price, quantity, 'phase1-create-iced-0001'),
    /different drink purchase/i,
  );
}
assert.equal(await stock(sm1, created), 6);
assert.equal((await db.query(`select count(*)::int n from public.products where name='Lemon Tea'`)).rows[0].n, 0);
check('an identical creation retry is stable, and a different payload for that key is rejected');

const beforeReassign = {
  products: (await db.query('select count(*)::int n from public.products')).rows[0].n,
  assignments: (await db.query('select count(*)::int n from public.branch_products')).rows[0].n,
  movements: (await db.query('select count(*)::int n from public.inventory_movements')).rows[0].n,
  creations: (await db.query('select count(*)::int n from public.cashier_drink_creations')).rows[0].n,
};
await db.exec(`update public.profiles set branch_id = '${sm2}' where id = '${cashier}'`);
await assert.rejects(
  createDrink(cashier, 'Iced Tea', '35.50', '4', 'phase1-create-iced-0001'),
  /created for another branch/i,
);
assert.equal(await stock(sm1, created), 6);
assert.equal(await stock(sm2, created), 0);
assert.equal((await db.query('select count(*)::int n from public.products')).rows[0].n, beforeReassign.products);
assert.equal((await db.query('select count(*)::int n from public.branch_products')).rows[0].n, beforeReassign.assignments);
assert.equal((await db.query('select count(*)::int n from public.inventory_movements')).rows[0].n, beforeReassign.movements);
assert.equal((await db.query('select count(*)::int n from public.cashier_drink_creations')).rows[0].n, beforeReassign.creations);
await db.exec(`update public.profiles set branch_id = '${sm1}' where id = '${cashier}'`);
const restored = (await createDrink(cashier, 'Iced Tea', '35.50', '4', 'phase1-create-iced-0001')).rows[0].id;
assert.equal(restored, created);
assert.equal(await stock(sm1, created), 6);
check('a creation retry after reassignment is rejected, and the original branch retry stays stable');

const sm2AssignmentsBefore = (await db.query(
  'select count(*)::int n from public.branch_products where product_id=$1 and branch_id=$2',
  [created, sm2],
)).rows[0].n;
await assert.rejects(
  asUser(otherCashier, () => db.query(
    'select public.record_branch_local_purchase($1::jsonb,null,$2)',
    [JSON.stringify([{ product_id: created, quantity: '1' }]), 'phase1-sm2-direct-00001'],
  )),
  /not enabled for sale at your branch/i,
);
const waterBefore = await stock(sm2, water);
await assert.rejects(
  asUser(otherCashier, () => db.query(
    'select public.record_branch_local_purchase($1::jsonb,null,$2)',
    [JSON.stringify([
      { product_id: water, quantity: '3' },
      { product_id: created, quantity: '1' },
    ]), 'phase1-sm2-mixed-000001'],
  )),
  /not enabled for sale at your branch/i,
);
assert.equal(await stock(sm2, water), waterBefore, 'a mixed purchase rolls back the valid line');
assert.equal(await stock(sm1, created), 6);
assert.equal(await stock(sm2, created), 0);
assert.equal((await db.query(
  'select count(*)::int n from public.branch_products where product_id=$1 and branch_id=$2',
  [created, sm2],
)).rows[0].n, sm2AssignmentsBefore);
assert.equal((await db.query(
  `select count(*)::int n from public.inventory_movements where notes like 'idem:phase1-sm2-%'`,
)).rows[0].n, 0);
assert.equal((await catalogNames(otherCashier)).includes('Iced Tea'), false);
check('another branch cannot purchase or enable the drink before manager assignment');

await asUser(mainMgr, () => db.query(
  'select public.configure_branch_products($1,$2::jsonb)',
  [sm2, JSON.stringify([{ product_id: created, selling_price: '36.00', is_active: true }])],
));
assert.ok((await catalogNames(otherCashier)).includes('Iced Tea'));
await asUser(otherCashier, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: created, quantity: '1' }]), 'phase1-sm2-after-000001'],
));
assert.equal(await stock(sm2, created), 1);
assert.equal(await stock(sm1, created), 6);
assert.equal(await stock(main, created), 0);
await asUser(mainMgr, () => db.query(
  'select public.configure_branch_products($1,$2::jsonb)',
  [sm2, JSON.stringify([{ product_id: created, selling_price: '36.00', is_active: false }])],
));
assert.equal((await catalogNames(otherCashier)).includes('Iced Tea'), false);
await assert.rejects(
  asUser(otherCashier, () => db.query(
    'select public.record_branch_local_purchase($1::jsonb,null,$2)',
    [JSON.stringify([{ product_id: created, quantity: '1' }]), 'phase1-sm2-disabled-001'],
  )),
  /not enabled for sale at your branch/i,
);
assert.equal(await stock(sm2, created), 1);
assert.equal((await db.query(
  'select is_active from public.branch_products where product_id=$1 and branch_id=$2',
  [created, sm2],
)).rows[0].is_active, false);
check('assignment allows the purchase, and disabling it blocks another without reactivating');

const suffixed = (await createDrink(cashier, 'Iced-Tea', '10', '1', 'phase1-create-suffix-01')).rows[0].id;
assert.equal((await db.query('select sku from public.products where id=$1', [suffixed])).rows[0].sku, 'ICED-TEA-2');
await assert.rejects(
  createDrink(otherCashier, 'iced tea', '10', '1', 'phase1-create-dupname-1'),
  /already exists/i,
);
assert.equal((await db.query(
  'select is_active from public.branch_products where product_id=$1 and branch_id=$2',
  [created, sm2],
)).rows[0].is_active, false, 'a duplicate name does not reactivate the existing drink at the other branch');
await assert.rejects(
  createDrink(cashier, 'Existing Cola', '10', '1', 'phase1-create-existing1'),
  /already exists/i,
);
assert.equal(await stock(sm1, otherDrink), 0);
assert.equal((await db.query(
  'select count(*)::int n from public.branch_products where product_id=$1 and branch_id=$2',
  [otherDrink, sm1],
)).rows[0].n, 0);
const managerNamed = (await asUser(mainMgr, () => db.query(
  `select id from public.create_complete_product('Manager Soda','MGR-SODA',null,'[]'::jsonb,'[]'::jsonb,'12','piece_stock','keep_at_branch',null,null)`,
))).rows[0].id;
await assert.rejects(
  createDrink(cashier, 'manager soda', '10', '1', 'phase1-create-mgrname-01'),
  /already exists/i,
);
assert.equal((await db.query(
  'select count(*)::int n from public.branch_products where product_id=$1 and branch_id=$2',
  [managerNamed, sm1],
)).rows[0].n, 0);
await assert.rejects(
  asUser(mainMgr, () => db.query(
    `select id from public.create_complete_product('Iced Tea','ICED-TEA-MGR',null,'[]'::jsonb,'[]'::jsonb,'12','piece_stock','keep_at_branch',null,null)`,
  )),
  /products_name_unique_ci|already exists/i,
);
assert.equal((await db.query(`select count(*)::int n from public.products where lower(trim(name))='iced tea'`)).rows[0].n, 1);
check('duplicate names and SKUs do not create or assign another branch');

await asUser(sellingMgr, () => db.query(
  'select public.record_branch_local_purchase($1::jsonb,null,$2)',
  [JSON.stringify([{ product_id: otherDrink, quantity: '2' }]), 'phase1-manager-seed-0001'],
));
assert.equal(await stock(sm1, otherDrink), 2);
assert.equal(await stock(sm2, otherDrink), 6);
assert.equal((await db.query(
  'select is_active from public.branch_products where product_id=$1 and branch_id=$2',
  [otherDrink, sm1],
)).rows[0].is_active, true);
check('a selling manager can still seed a local purchase onto that manager branch');

for (const [name, price, quantity, key] of [
  ['A', '10', '1', 'phase1-invalid-name-0001'],
  ['', '10', '1', 'phase1-invalid-blank-001'],
  ['Valid Drink', '0', '1', 'phase1-invalid-price-001'],
  ['Valid Drink', '-1', '1', 'phase1-invalid-neg-000001'],
  ['Valid Drink', '1.234', '1', 'phase1-invalid-scale-0001'],
  ['Valid Drink', '10', '0', 'phase1-invalid-qty-000001'],
  ['Valid Drink', '10', '0.3', 'phase1-invalid-step-0001'],
]) {
  await assert.rejects(createDrink(cashier, name, price, quantity, key));
}
assert.equal((await db.query(`select count(*)::int n from public.products where name='Valid Drink'`)).rows[0].n, 0);
check('invalid names, prices, and quantities create nothing');

await db.exec(`update public.profiles set is_active=false where id='${cashier}'`);
await assert.rejects(createDrink(cashier, 'Hidden Drink', '10', '1', 'phase1-inactive-cashier1'), /cashier access/i);
await db.exec(`update public.profiles set is_active=true where id='${cashier}'`);
await assert.rejects(createDrink(owner, 'Owner Drink', '10', '1', 'phase1-owner-create-0001'), /cashier access/i);
await assert.rejects(createDrink(mainMgr, 'Manager Drink', '10', '1', 'phase1-manager-create-01'), /cashier access/i);
await assert.rejects(
  asUser(cashier, () => db.query(
    `select public.create_complete_product('Cashier Meal','CASH-MEAL',null,'[]'::jsonb,'[]'::jsonb,'10','piece_stock','keep_at_branch',null,null)`,
  )),
  /Main Branch Manager/i,
);
check('inactive cashiers, other roles, and the manager product RPC stay blocked');

await db.exec(`
  insert into public.shifts(id,branch_id,cashier_id,status,started_at,ended_at,reconciliation_required)
  values ('${id(30)}','${sm1}','${cashier}','closed',now() - interval '2 hours',now() - interval '1 hour',true);
`);
await assert.rejects(createDrink(cashier, 'Pending Drink', '10', '1', 'phase1-pending-create-01'), /pending remittance/i);
await assert.rejects(
  asUser(cashier, () => db.query(
    'select public.record_branch_local_purchase($1::jsonb,null,$2)',
    [JSON.stringify([{ product_id: water, quantity: '1' }]), 'phase1-pending-buy-00001'],
  )),
  /pending remittance/i,
);
const duringPending = (await createDrink(cashier, 'Iced Tea', '35.50', '4', 'phase1-create-iced-0001')).rows[0].id;
assert.equal(duringPending, created);
assert.equal(await stock(sm1, created), 6);
await assert.rejects(
  createDrink(cashier, 'Iced Tea', '40', '4', 'phase1-create-iced-0001'),
  /different drink purchase/i,
);
assert.equal(await stock(sm1, created), 6);
await db.exec(`update public.shifts set reconciliation_required=false, inventory_reconciliation_required=false where id='${id(30)}'`);
check('pending remittance blocks a new purchase, and the original creation key still replays');

const beforeFreeze = {
  products: (await db.query('select count(*)::int n from public.products')).rows[0].n,
  assignments: (await db.query('select count(*)::int n from public.branch_products')).rows[0].n,
  movements: (await db.query('select count(*)::int n from public.inventory_movements')).rows[0].n,
  creations: (await db.query('select count(*)::int n from public.cashier_drink_creations')).rows[0].n,
};
await db.exec(`
  insert into public.shifts(id,branch_id,cashier_id,status,started_at,ended_at,reconciliation_required,inventory_reconciliation_required)
  values ('${id(31)}','${sm2}','${otherCashier}','closed',now() - interval '2 hours',now() - interval '1 hour',false,false);
  insert into public.shift_reconciliations(shift_id,branch_id,expected_cash,actual_cash,difference,result,recorded_by,reconciled_at)
  values ('${id(31)}','${sm2}',100,100,0,'exact','${otherCashier}',now());
`);
await assert.rejects(
  createDrink(otherCashier, 'Frozen Drink', '10', '1', 'phase1-frozen-create-01'),
  /frozen after final close/i,
);
assert.equal((await db.query('select count(*)::int n from public.products')).rows[0].n, beforeFreeze.products);
assert.equal((await db.query('select count(*)::int n from public.branch_products')).rows[0].n, beforeFreeze.assignments);
assert.equal((await db.query('select count(*)::int n from public.inventory_movements')).rows[0].n, beforeFreeze.movements);
assert.equal((await db.query('select count(*)::int n from public.cashier_drink_creations')).rows[0].n, beforeFreeze.creations);
assert.equal((await db.query(`select count(*)::int n from public.products where name='Frozen Drink'`)).rows[0].n, 0);
check('a same-day finalized shift rejects drink creation and creates nothing');

const beforeRollback = (await db.query('select count(*)::int n from public.products')).rows[0].n;
await db.exec(`
  create function pg_temp.fail_cashier_drink_move() returns trigger language plpgsql as $fn$
  begin
    if new.notes like 'idem:phase1-rollback-key%' then
      raise exception 'forced movement failure';
    end if;
    return new;
  end;
  $fn$;
  create trigger fail_cashier_drink_move
  before insert on public.inventory_movements
  for each row execute function pg_temp.fail_cashier_drink_move();
`);
await assert.rejects(createDrink(cashier, 'Rollback Drink', '10', '1', 'phase1-rollback-key01'), /forced movement failure/);
await db.exec('drop trigger fail_cashier_drink_move on public.inventory_movements');
assert.equal((await db.query('select count(*)::int n from public.products')).rows[0].n, beforeRollback);
assert.equal((await db.query(`select count(*)::int n from public.products where name='Rollback Drink'`)).rows[0].n, 0);
assert.equal((await db.query(`select count(*)::int n from public.cashier_drink_creations where idempotency_key='phase1-rollback-key01'`)).rows[0].n, 0);
check('a movement failure rolls back the product, assignment, and creation record');

await asUser(owner, () => db.query('select public.set_fractional_piece_ops_enabled(true)'));
const half = (await createDrink(cashier, 'Half Tea', '15', '0.5', 'phase1-half-create-0001')).rows[0].id;
assert.equal(await stock(sm1, half), 0.5);
await assert.rejects(createDrink(cashier, 'Bad Step Tea', '15', '0.3', 'phase1-bad-step-000001'), /half-step|whole numbers/i);
await asUser(owner, () => db.query('select public.set_fractional_piece_ops_enabled(false)'));
check('half-step creation follows the existing fractional ops gate');

console.log(`cashier drink creation passed: ${passed} checks`);
