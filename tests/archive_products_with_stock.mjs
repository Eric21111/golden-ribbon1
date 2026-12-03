// Archive a product that still has stock (migration 20261203090000).
// Archiving never moves, wastes or deletes stock. Only a held return blocks it. The tests cover what that
// opens up: End Shift with archived stock, the automatic leftover return, the dashboard count, restore,
// permanent delete, and re-running the migration. PGlite runs the full migration set; production is never touched.
process.on('uncaughtException', (e) => {
  console.error(e.message, e.detail ?? '', e.where ?? '', e.stack?.split('\n').slice(-3).join('\n'));
  process.exit(1);
});
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { verifiedClose } from './_verified_cashier_close.mjs';

const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users(id uuid primary key,email text,encrypted_password text);
create table auth.identities(id uuid primary key,user_id uuid references auth.users on delete cascade);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade);
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema public,auth to authenticated; grant execute on function auth.uid() to authenticated;`);
const migrationFiles = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
const readMigration = (file) =>
  readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists pgcrypto;/g, '');
for (const file of migrationFiles) {
  try {
    await db.exec(readMigration(file));
  } catch (error) {
    throw new Error(`${file}: ${error?.message ?? error}`);
  }
}

const id = (n) => `81200000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1), manager = id(2), cashier = id(3), branch = id(4);
const keep = id(10), unsold = id(11), liveUnsold = id(12), other = id(13), held = id(14);

await db.exec("insert into public.branches(name,code,is_main_branch) values ('Main Branch','MAIN',true) on conflict do nothing");
const main = (await db.query('select id from public.branches where is_main_branch')).rows[0].id;
await db.exec(`insert into auth.users values ('${owner}','owner@test','h'),('${manager}','manager@test','h'),('${cashier}','cashier@test','h');
insert into auth.identities select id,id from auth.users; insert into auth.sessions select id,id from auth.users;
insert into public.branches(id,name,code) values ('${branch}','Test booth','TB');
insert into public.profiles(id,full_name,role,branch_id) values
  ('${owner}','Test Owner','owner','${main}'),
  ('${manager}','Test Manager','manager','${main}'),
  ('${cashier}','Test Cashier','cashier','${branch}');
insert into public.products(id,name,sku,selling_price,closing_stock_behavior) values
  ('${keep}','Keep Rice','KR',10,'keep_at_branch'),
  ('${unsold}','Unsold Roll','UR',10,'record_as_unsold'),
  ('${liveUnsold}','Live Roll','LR',10,'record_as_unsold'),
  ('${other}','Other Item','OI',10,'keep_at_branch'),
  ('${held}','Held Item','HI',10,'keep_at_branch');
insert into public.branch_products(branch_id,product_id,selling_price) values
  ('${branch}','${keep}',10),('${branch}','${unsold}',10),('${branch}','${liveUnsold}',10),
  ('${branch}','${other}',10),('${branch}','${held}',10);
insert into public.branch_inventory(branch_id,product_id,quantity_on_hand,quantity_awaiting_return) values
  ('${branch}','${keep}',5,0),('${main}','${keep}',7,0),
  ('${branch}','${unsold}',4,0),
  ('${branch}','${liveUnsold}',2,0),
  ('${branch}','${other}',3,0),('${main}','${other}',3,0),
  ('${branch}','${held}',3,1);`);

const as = async (user, fn) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false)`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
};
const archive = (productId, user = manager) =>
  as(user, () => db.query('select * from public.archive_product($1)', [productId])).then((r) => r.rows[0]);
const restore = (productId, user = manager) =>
  as(user, () => db.query('select * from public.restore_product($1)', [productId])).then((r) => r.rows[0]);
const qty = async (productId, branchId = branch) =>
  (await db.query('select quantity_on_hand::text q, quantity_awaiting_return::text h from public.branch_inventory where product_id=$1 and branch_id=$2', [productId, branchId])).rows[0];
const movements = async (productId) =>
  (await db.query('select count(*)::int n from public.inventory_movements where product_id=$1', [productId])).rows[0].n;
const dashboardCount = async () =>
  Number((await as(manager, () => db.query('select public.get_manager_dashboard_metrics() m'))).rows[0].m.current_inventory_count);

// 1. Static checks on the deployed function text.
const defs = (
  await db.query(`select
    pg_get_functiondef('public.archive_product(uuid)'::regprocedure) as archive,
    pg_get_functiondef('public.build_shift_close_preview(public.shifts)'::regprocedure) as preview,
    pg_get_functiondef('public.populate_shift_close_baselines(public.shifts)'::regprocedure) as baselines,
    pg_get_functiondef('public.apply_leftover_return(uuid,text,text)'::regprocedure) as leftover,
    pg_get_functiondef('public.get_manager_dashboard_metrics()'::regprocedure) as dashboard,
    pg_get_functiondef('public.reject_archived_product_operation()'::regprocedure) as trigger`)
).rows[0];
assert.doesNotMatch(defs.archive, /stock remains/, 'archive no longer refuses stock on hand');
assert.match(defs.archive, /held return remains at/);
assert.match(defs.archive, /branch_inventory[\s\S]*order by branch_id[\s\S]*for update[\s\S]*from public\.products[\s\S]*for update/i, 'lock order is unchanged');
assert.match(defs.preview, /p\.archived_at is null\)\s+as returnable/);
assert.match(defs.baselines, /p\.archived_at is not null then 'keep_at_branch'/);
assert.match(defs.leftover, /p\.archived_at is null/);
assert.match(defs.dashboard, /ap\.archived_at is not null/);
assert.match(defs.trigger, /Shift close inventory reconciliation/);

// 2. Only the Main Branch Manager can archive; a held return still blocks it.
await assert.rejects(archive(keep, cashier), /Unauthorized/);
await assert.rejects(archive(keep, owner), /Unauthorized/);
await assert.rejects(archive(held), /Cannot archive this product while a held return remains at Test booth\./);
assert.equal((await db.query('select archived_at from public.products where id=$1', [held])).rows[0].archived_at, null);
assert.deepEqual(await qty(held), { q: '3.000', h: '1.000' });

// 3. A shift is open when the product is archived, after a sale of the same product.
const shift = (await as(cashier, () => db.query('select public.start_cashier_shift() id'))).rows[0].id;
await as(cashier, () =>
  db.query("select public.confirm_sale($1,$2::jsonb,10,'archive-stock-sale-001','standard','gcash')", [shift, JSON.stringify([{ product_id: keep, quantity: 1 }])]),
);
assert.equal((await qty(keep)).q, '4.000');

const dashboardBefore = await dashboardCount();
const keepMovesBefore = await movements(keep);
const unsoldMovesBefore = await movements(unsold);
const archivedKeep = await archive(keep);
assert.ok(archivedKeep.archived_at, 'a product with stock can be archived');
assert.ok((await archive(unsold)).archived_at, 'a record-as-unsold product with stock can be archived');
assert.equal((await archive(keep)).archived_at.toISOString(), archivedKeep.archived_at.toISOString(), 'repeating archive changes nothing');
assert.deepEqual(await qty(keep), { q: '4.000', h: '0.000' }, 'branch balance is kept');
assert.deepEqual(await qty(keep, main), { q: '7.000', h: '0.000' }, 'Main balance is kept');
assert.deepEqual(await qty(unsold), { q: '4.000', h: '0.000' });
assert.equal(await movements(keep), keepMovesBefore, 'archive writes no stock movement');
assert.equal(await movements(unsold), unsoldMovesBefore);
assert.equal(await dashboardCount(), dashboardBefore - 1, 'Products in stock no longer counts the archived product');

// 4. Archived stock is hidden and cannot be sold, but nothing is lost.
assert.equal((await as(cashier, () => db.query('select product_id from public.list_cashier_day_stock()'))).rows.some((r) => r.product_id === keep), false);
await assert.rejects(
  as(cashier, () =>
    db.query("select public.confirm_sale($1,$2::jsonb,10,'archive-stock-sale-002','standard','gcash')", [shift, JSON.stringify([{ product_id: keep, quantity: 1 }])]),
  ),
  /Archived products cannot be sold/,
);
assert.equal((await qty(keep)).q, '4.000');

// 5. Restore keeps the exact balances; archive again for the End Shift checks.
const restored = await restore(keep);
assert.equal(restored.archived_at, null);
assert.deepEqual(await qty(keep), { q: '4.000', h: '0.000' });
assert.deepEqual(await qty(keep, main), { q: '7.000', h: '0.000' });
assert.ok((await archive(keep)).archived_at);

// 6. A product with a balance is never deleted, only restored.
await assert.rejects(as(manager, () => db.query('select public.delete_archived_product($1)', [keep])), /records must be kept/);
assert.equal((await db.query('select count(*)::int n from public.products where id=$1', [keep])).rows[0].n, 1);

// 7. End Shift preview: archived stock is counted but never returnable.
await db.exec('reset role');
const preview = (await as(cashier, () => verifiedClose(db, shift))).rows[0].p;
const line = (productId) => preview.products.find((p) => p.product_id === productId);
assert.ok(line(keep) && line(unsold), 'archived stock stays in the End Shift count');
assert.equal(line(keep).returnable, false);
assert.equal(line(unsold).returnable, false);
assert.equal(line(keep).requires_count, true);
assert.equal(line(other).returnable, true);
assert.equal(line(liveUnsold).returnable, true);
const baselineBehavior = async (productId) =>
  (await db.query('select closing_stock_behavior::text b from public.shift_product_close_baselines where shift_id=$1 and product_id=$2', [shift, productId])).rows[0].b;
assert.equal(await baselineBehavior(unsold), 'keep_at_branch', 'archived record-as-unsold closes as keep at branch');
assert.equal(await baselineBehavior(keep), 'keep_at_branch');
assert.equal(await baselineBehavior(liveUnsold), 'record_as_unsold', 'live products keep their policy');

// 8. Older close path (no selection): a count excess on archived stock is booked, a leftover is never reserved.
const exactCounts = (bump = {}) =>
  JSON.stringify(preview.products.map((p) => ({
    product_id: p.product_id,
    actual_remaining: String(Number(p.system_balance_before_waste) + (bump[p.product_id] ?? 0)),
    waste_quantity: '0',
  })));
await db.exec('begin');
await as(cashier, () =>
  db.query('select public.finalize_cashier_shift_reconciliation($1,$2::text,$3::jsonb,$4::text)', [shift, '0', exactCounts({ [keep]: 1 }), '10']),
);
assert.equal((await qty(keep)).q, '5.000', 'a count excess on archived stock is booked instead of failing the close');
assert.equal((await qty(unsold)).h, '0.000', 'archived leftover is not reserved as a held return');
assert.equal((await qty(liveUnsold)).h, '2.000', 'a live record-as-unsold product still reserves its leftover');
assert.equal(
  (await db.query("select count(*)::int n from public.inventory_movements where product_id=$1 and movement_type='adjustment' and notes='Shift close inventory reconciliation'", [keep])).rows[0].n,
  1,
);
await db.exec('rollback');
await db.exec('reset role');
assert.equal((await qty(keep)).q, '4.000', 'the rolled-back close left the balance alone');
assert.equal((await db.query('select count(*)::int n from public.shift_reconciliations where shift_id=$1', [shift])).rows[0].n, 0);

// 9. A direct insert of a positive adjustment on an archived product is still refused.
await assert.rejects(
  db.query("insert into public.inventory_movements(branch_id,product_id,movement_type,quantity,reference_type,notes) values ($1,$2,'adjustment',1,'adjustment','Manual')", [branch, keep]),
  /Archived products cannot be used for new stock operations/,
);

// 10. Selected-returns close: archived stock cannot be selected; archived stock can be wasted at close.
const close = (ids, waste = {}) =>
  as(cashier, () => db.query("select public.close_shift_with_returns($1,'0','10',$2::uuid[],$3::jsonb) r", [shift, ids, JSON.stringify(waste)])).then((r) => r.rows[0].r);
await assert.rejects(close([keep]), /cannot be returned/);
await assert.rejects(close([unsold]), /cannot be returned/);
assert.equal((await db.query('select count(*)::int n from public.shift_reconciliations where shift_id=$1', [shift])).rows[0].n, 0);
const closed = await close([other], { [keep]: 1 });
assert.ok(closed.return_number, 'the shift closes and returns the selected live product');
assert.deepEqual(
  (await db.query('select product_id from public.stock_return_items where stock_return_id=$1', [closed.return_id])).rows.map((r) => r.product_id),
  [other],
  'only the selected live product is returned',
);
assert.deepEqual(await qty(keep), { q: '3.000', h: '0.000' }, 'archived stock stays at the branch, minus the waste recorded at close');
assert.deepEqual(await qty(unsold), { q: '4.000', h: '0.000' }, 'archived record-as-unsold stock is not reserved');
assert.equal(
  Number((await db.query('select actual_remaining from public.shift_product_reconciliations where shift_id=$1 and product_id=$2', [shift, keep])).rows[0].actual_remaining),
  3,
  'archived stock was counted at End Shift',
);
assert.equal((await close([other], { [keep]: 1 })).idempotent, true, 'repeating the same close is idempotent');

// 11. The automatic leftover return skips archived stock instead of aborting.
const leftoverKey = 'archive-leftover-key-0001';
const leftoverId = (await db.query('select public.apply_leftover_return($1,null,$2) id', [cashier, leftoverKey])).rows[0].id;
assert.ok(leftoverId, 'a leftover return is created for the live stock that remains');
assert.deepEqual(
  (await db.query('select product_id from public.stock_return_items where stock_return_id=$1 order by product_id', [leftoverId])).rows.map((r) => r.product_id),
  [liveUnsold, held],
  'live stock is returned and archived stock is skipped',
);
assert.equal((await db.query('select public.apply_leftover_return($1,null,$2) id', [cashier, leftoverKey])).rows[0].id, leftoverId, 'leftover return is idempotent');
assert.deepEqual(await qty(keep), { q: '3.000', h: '0.000' });
assert.deepEqual(await qty(unsold), { q: '4.000', h: '0.000' });

// 12. Restore after all of this still keeps the exact balances.
const restoredAgain = await restore(keep);
assert.equal(restoredAgain.archived_at, null);
assert.deepEqual(await qty(keep), { q: '3.000', h: '0.000' });
assert.deepEqual(await qty(keep, main), { q: '7.000', h: '0.000' });
assert.equal(await dashboardCount(), dashboardBefore, 'a restored product counts again');

// 13. The migration can be applied a second time without changing anything.
await db.exec('reset role');
const afterFirst = (
  await db.query(`select md5(pg_get_functiondef('public.archive_product(uuid)'::regprocedure)
    || pg_get_functiondef('public.build_shift_close_preview(public.shifts)'::regprocedure)
    || pg_get_functiondef('public.populate_shift_close_baselines(public.shifts)'::regprocedure)
    || pg_get_functiondef('public.apply_leftover_return(uuid,text,text)'::regprocedure)
    || pg_get_functiondef('public.get_manager_dashboard_metrics()'::regprocedure)
    || pg_get_functiondef('public.reject_archived_product_operation()'::regprocedure)) h`)
).rows[0].h;
await db.exec(readMigration('20261203090000_archive_products_with_stock.sql'));
const afterSecond = (
  await db.query(`select md5(pg_get_functiondef('public.archive_product(uuid)'::regprocedure)
    || pg_get_functiondef('public.build_shift_close_preview(public.shifts)'::regprocedure)
    || pg_get_functiondef('public.populate_shift_close_baselines(public.shifts)'::regprocedure)
    || pg_get_functiondef('public.apply_leftover_return(uuid,text,text)'::regprocedure)
    || pg_get_functiondef('public.get_manager_dashboard_metrics()'::regprocedure)
    || pg_get_functiondef('public.reject_archived_product_operation()'::regprocedure)) h`)
).rows[0].h;
assert.equal(afterSecond, afterFirst, 're-running the migration is a no-op');

await db.close();
console.log('Archive products with stock passed: archive with stock, held return refusal, mid-shift archive, End Shift count, leftover return, dashboard, restore, delete, re-run.');
