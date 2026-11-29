// Phase 3: a cashier drink is a normal product the Main Branch Manager can see,
// and its stock stays on the branch that bought it.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { verifiedClose } from './_verified_cashier_close.mjs';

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
  await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists pgcrypto;/g, ''));
}

const id = (n) => `30140000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1);
const mainMgr = id(2);
const cashier = id(3);
const other = id(4);
const main = id(10);
const sm1 = id(11);
const sm2 = id(12);

await db.exec(`
  insert into auth.users(id, email) values
    ('${owner}','owner@test'),('${mainMgr}','main@test'),('${cashier}','sm1@test'),('${other}','sm2@test');
  insert into public.branches(id,name,code,is_main_branch,is_active) values
    ('${main}','Main','MAIN',true,true),
    ('${sm1}','SM 1','SM1',false,true),
    ('${sm2}','SM 2','SM2',false,true);
  insert into public.profiles(id,full_name,role,branch_id,is_active) values
    ('${owner}','Owner','owner',null,true),
    ('${mainMgr}','Main Manager','manager','${main}',true),
    ('${cashier}','Ana','cashier','${sm1}',true),
    ('${other}','Ben','cashier','${sm2}',true);
`);

const asUser = async (userId, work) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await work();
  } finally {
    await db.exec('reset role');
  }
};
const stock = async (branch, product) => {
  const rows = (await db.query(
    'select quantity_on_hand q from public.branch_inventory where branch_id=$1 and product_id=$2',
    [branch, product],
  )).rows;
  return rows.length ? Number(rows[0].q) : 0;
};
const posQty = async (userId, product) => {
  const rows = (await asUser(userId, () => db.query('select * from public.list_cashier_pos_inventory()'))).rows;
  const row = rows.find((item) => item.product_id === product);
  return row ? Number(row.sellable_quantity ?? row.quantity_on_hand) : null;
};
const dayQty = async (userId, product) => {
  const rows = (await asUser(userId, () => db.query('select * from public.list_cashier_day_stock()'))).rows;
  const row = rows.find((item) => item.product_id === product);
  return row ? Number(row.available) : null;
};

const shift = (await asUser(cashier, () => db.query('select public.start_cashier_shift() id'))).rows[0].id;
const royal = (await asUser(cashier, () => db.query(
  `select public.create_cashier_drink_purchase('Royal','25','24','phase3-royal-create-01') id`,
))).rows[0].id;
const replay = (await asUser(cashier, () => db.query(
  `select public.create_cashier_drink_purchase('  royal  ','25.00','24.000','phase3-royal-create-01') id`,
))).rows[0].id;
assert.equal(replay, royal);
assert.equal(await stock(sm1, royal), 24);
assert.equal(await stock(main, royal), 0);
assert.equal(await stock(sm2, royal), 0);
assert.equal(await posQty(cashier, royal), 24);
assert.equal(await dayQty(cashier, royal), 24);

const visible = (await asUser(mainMgr, () => db.query(
  `select name, product_category, is_active, sell_in_pos, is_non_returnable from public.products where id=$1`,
  [royal],
))).rows[0];
assert.equal(visible.name, 'Royal');
assert.equal(visible.product_category, 'drinks');
assert.equal(visible.is_active, true);
assert.equal(visible.sell_in_pos, true);
assert.equal(visible.is_non_returnable, true);
const origin = (await asUser(mainMgr, () => db.query(
  'select branch_name, cashier_name from public.cashier_drink_origin($1)',
  [royal],
))).rows[0];
assert.deepEqual(origin, { branch_name: 'SM 1', cashier_name: 'Ana' });
await assert.rejects(
  asUser(cashier, () => db.query('select * from public.cashier_drink_origin($1)', [royal])),
  /Main Branch Manager/,
);
await assert.rejects(
  asUser(other, () => db.query('select * from public.cashier_drink_creations')),
  /permission denied/i,
);

const sale = (await asUser(cashier, () => db.query(
  `select * from public.confirm_sale($1,$2::jsonb,'50','phase3-royal-sale-0001','standard','cash')`,
  [shift, JSON.stringify([{ product_id: royal, quantity: 2 }])],
))).rows[0];
assert.equal(Number(sale.total_amount), 50);
assert.equal(await stock(sm1, royal), 22);
assert.equal(await posQty(cashier, royal), 22);

await asUser(cashier, () => db.query(
  `select public.record_branch_local_purchase($1::jsonb,null,'phase3-royal-restock01')`,
  [JSON.stringify([{ product_id: royal, quantity: '10' }])],
));
assert.equal(await stock(sm1, royal), 32);
assert.equal(await stock(main, royal), 0);
assert.equal(await stock(sm2, royal), 0);
assert.equal(await posQty(other, royal), null);
await assert.rejects(
  asUser(other, () => db.query(
    `select public.record_branch_local_purchase($1::jsonb,null,'phase3-sm2-before-0001')`,
    [JSON.stringify([{ product_id: royal, quantity: '1' }])],
  )),
  /not enabled for sale at your branch/i,
);
const otherShift = (await asUser(other, () => db.query('select public.start_cashier_shift() id'))).rows[0].id;
await assert.rejects(
  asUser(other, () => db.query(
    `select public.confirm_sale($1,$2::jsonb,'25','phase3-sm2-sale-000001','standard','cash')`,
    [otherShift, JSON.stringify([{ product_id: royal, quantity: 1 }])],
  )),
);

await asUser(mainMgr, () => db.query(
  'select public.configure_branch_products($1,$2::jsonb)',
  [sm2, JSON.stringify([{ product_id: royal, selling_price: '25', is_active: true }])],
));
await asUser(other, () => db.query(
  `select public.record_branch_local_purchase($1::jsonb,null,'phase3-sm2-after-00001')`,
  [JSON.stringify([{ product_id: royal, quantity: '4' }])],
));
assert.equal(await stock(sm2, royal), 4);
await asUser(other, () => db.query(
  `select public.confirm_sale($1,$2::jsonb,'25','phase3-sm2-sale-000002','standard','cash')`,
  [otherShift, JSON.stringify([{ product_id: royal, quantity: 1 }])],
));
assert.equal(await stock(sm2, royal), 3);
assert.equal(await stock(sm1, royal), 32);
assert.equal(await posQty(other, royal), 3);

const item = (await db.query('select id, quantity from public.sale_items where sale_id=$1', [sale.id])).rows[0];
await asUser(cashier, () => db.query(
  `select public.void_cashier_sale_item($1,1,$2,'Wrong quantity','')`,
  [item.id, item.quantity],
));
assert.equal(await stock(sm1, royal), 33);
assert.equal(Number((await db.query('select total_amount q from public.sales where id=$1', [sale.id])).rows[0].q), 25);

const meal = (await asUser(mainMgr, () => db.query(
  `select id from public.create_complete_product($1,$2,null,$3::jsonb,$4::jsonb,null,'piece_stock','keep_at_branch',null,$5::jsonb)`,
  [
    'Chicken Curry',
    'CURRY-P3',
    JSON.stringify([{ name: 'With Rice', default_price: '80.00' }]),
    JSON.stringify([{ branch_id: sm1, variants: [{ name: 'With Rice', selling_price: '80.00' }] }]),
    JSON.stringify([{ variant_name: 'With Rice', drink_product_id: royal }]),
  ],
))).rows[0].id;
await asUser(mainMgr, () => db.query('select public.set_product_status($1,true)', [meal]));
const variant = (await db.query(
  `select id from public.branch_product_variants where product_id=$1 and branch_id=$2 and name='With Rice'`,
  [meal, sm1],
)).rows[0].id;
await db.query(
  `insert into public.branch_inventory(branch_id, product_id, quantity_on_hand)
   values ($1,$2,5)
   on conflict (branch_id, product_id) do update set quantity_on_hand = excluded.quantity_on_hand`,
  [sm1, meal],
);
await db.query(
  `insert into public.shift_product_opening_stock(shift_id, branch_id, product_id, product_name_snapshot, opening_quantity)
   values ($1,$2,$3,'Chicken Curry',5)`,
  [shift, sm1, meal],
);
await asUser(cashier, () => db.query(
  `select public.confirm_sale($1,$2::jsonb,'80','phase3-meal-drink-0001','standard','cash')`,
  [shift, JSON.stringify([{ product_id: meal, variant_id: variant, drink_product_id: royal, quantity: 1 }])],
));
assert.equal(await stock(sm1, royal), 32, 'the meal drink choice deducts Royal at SM 1');
assert.equal(await posQty(cashier, royal), 32);

const movements = (await db.query(
  `select quantity::numeric q from public.inventory_movements
   where product_id=$1 and branch_id=$2 and reference_type='local_purchase' order by quantity`,
  [royal, sm1],
)).rows.map((row) => Number(row.q));
assert.deepEqual(movements, [10, 24]);

const archiveId = (await asUser(cashier, () => db.query(
  `select public.create_cashier_drink_purchase('Archive Tea','15','2','phase3-archive-drink01') id`,
))).rows[0].id;
await asUser(cashier, () => db.query(
  `select public.confirm_sale($1,$2::jsonb,'30','phase3-archive-sale-0001','standard','cash')`,
  [shift, JSON.stringify([{ product_id: archiveId, quantity: 2 }])],
));
const preview = (await asUser(cashier, () => verifiedClose(db, shift))).rows[0].p;
const royalPreview = preview.products.find((row) => row.product_id === royal);
assert.ok(royalPreview, 'a drink created during the shift is in the close preview');
assert.equal(Number(royalPreview.opening_quantity), 0);
assert.equal(Number(royalPreview.adjustment_quantity), 35);
assert.equal(Number(royalPreview.sold_quantity), 3);
assert.equal(Number(royalPreview.system_balance_before_waste), 32);
const counts = preview.products.map((row) => ({
  product_id: row.product_id,
  actual_remaining: String(row.system_balance_before_waste),
  waste_quantity: '0',
}));
const closed = (await asUser(cashier, () => db.query(
  `select public.finalize_cashier_shift_reconciliation($1,$2::text,$3::jsonb,$4::text) r`,
  [shift, String(preview.expected_cash), JSON.stringify(counts), '0'],
))).rows[0].r;
assert.equal(closed.status, 'reconciled');
assert.equal(await stock(sm1, royal), 32, 'unsold Royal stays at SM 1 after End Shift');
assert.equal(await stock(main, royal), 0);
assert.equal(await stock(sm2, royal), 3);

const edited = (await asUser(mainMgr, () => db.query(
  'select is_active from public.set_product_status($1,false)',
  [royal],
))).rows[0];
assert.equal(edited.is_active, false);
await asUser(mainMgr, () => db.query('select public.set_product_status($1,true)', [royal]));

const archived = (await asUser(mainMgr, () => db.query(
  'select archived_at from public.archive_product($1)',
  [archiveId],
))).rows[0];
assert.ok(archived.archived_at);
assert.equal(await posQty(cashier, archiveId), null);
const managerSoda = (await asUser(mainMgr, () => db.query(
  `select id from public.create_complete_product('Manager Soda','MGR-SODA',null,'[]'::jsonb,'[]'::jsonb,'12','piece_stock','keep_at_branch',null,null)`,
))).rows[0].id;
assert.equal((await asUser(mainMgr, () => db.query('select * from public.cashier_drink_origin($1)', [managerSoda]))).rows.length, 0);
assert.equal((await db.query(
  'select count(*)::int n from public.branch_products where product_id=$1 and branch_id=$2',
  [managerSoda, sm2],
)).rows[0].n, 0);

const read = (file) => readFileSync(file, 'utf8');
assert.match(read('app/(cashier)/cashier/local-purchase.tsx'), /queryKey: \['local-purchase-catalog', profile\?\.branch_id\]/);
assert.match(read('src/hooks/useInventory.ts'), /queryKeys\.cashierPosInventory/);
assert.match(read('src/lib/queryKeys.ts'), /cashierPosInventory: \(branchId: string\) => \['inventory', 'cashier-pos', branchId\]/);
assert.match(read('app/(cashier)/cashier/inventory.tsx'), /\['cashier-day-stock', profile\?\.id, profile\?\.branch_id\]/);
assert.match(read('src/hooks/useProducts.ts'), /queryKeys\.products\(search, activeOnly\)/);
assert.match(read('app/(cashier)/cashier/payment.tsx'), /\['cashier-product-categories'\]/);
assert.match(read('src/features/stock/CreateDrinkPurchase.tsx'), /\['local-purchase-catalog'\][\s\S]*\['inventory'\][\s\S]*\['cashier-day-stock'\][\s\S]*\['products'\][\s\S]*\['cashier-product-categories'\]/);
assert.match(read('app/(manager)/manager/products/index.tsx'), /getCashierDrinkOrigin/);
assert.match(read('src/features/products/EditProductWizard.tsx'), /Created by \$\{origin\.cashierName\} at \$\{origin\.branchName\}\./);

console.log('cashier drink phase 3: ok');
