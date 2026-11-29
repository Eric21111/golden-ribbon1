import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const createWizard = readFileSync('src/features/products/CreateProductWizard.tsx', 'utf8');
const editWizard = readFileSync('src/features/products/EditProductWizard.tsx', 'utf8');
assert.doesNotMatch(createWizard, /Default\/base price|Pricing type|Single price/);
assert.doesNotMatch(editWizard, /Default\/base price|Pricing type|Single price/);
assert.match(editWizard, /ProductStatusField/);
assert.doesNotMatch(editWizard, /canActivate/);
assert.match(createWizard, /priceDrafts/);
assert.match(editWizard, /priceDrafts/);
assert.doesNotMatch(createWizard, /ProductForm/);
assert.doesNotMatch(editWizard, /ProductForm/);

const products = readFileSync('app/(manager)/manager/products/index.tsx', 'utf8');
assert.match(products, /setProductStatus/);
assert.doesNotMatch(products, /Inactive until opening stock/);
assert.doesNotMatch(products, /canActivate=/);
assert.match(products, /createCompleteProduct|useCreateCompleteProduct/);
assert.match(products, /tryBeginSubmit/);
// Edit now saves atomically (info + variants + branch pricing in one transaction) via
// update_complete_product instead of chaining per-variant/per-branch-variant RPCs —
// see tests/update_complete_product_integrity.mjs for that contract.
assert.match(products, /update_complete_product|useUpdateCompleteProduct/);

const branches = readFileSync('src/features/branches/BranchForm.tsx', 'utf8');
assert.match(branches, /protectMainBranch \|\| isMainBranch \? null/);

const errors = readFileSync('src/lib/errors.ts', 'utf8');
assert.match(errors, /Each variant needs a name and a price/);
assert.match(errors, /Each selling branch needs a valid price/);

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
    readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists pgcrypto;/g, ''),
  );
}

const id = (n) => `29000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1);
const mainMgr = id(2);
const main = id(10);
const sm1 = id(11);
const sm2 = id(12);
const product = id(20);
const created = id(21);

await db.exec(`
  insert into auth.users values ('${owner}','o@test'),('${mainMgr}','m@test');
  insert into public.branches(id,name,code,is_main_branch) values
    ('${main}','Main','MAIN',true),('${sm1}','SM1','SM1',false),('${sm2}','SM2','SM2',false);
  insert into public.profiles(id,full_name,role,branch_id) values
    ('${owner}','Owner','owner',null),('${mainMgr}','Main Manager','manager','${main}');
`);

const asUser = async (userId, work) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await work();
  } finally {
    await db.exec('reset role');
  }
};

await db.exec(
  `insert into public.products(id,name,sku,selling_price,is_active) values ('${product}','Chicken','CH',80,false)`,
);
await db.exec(`update public.products set is_active=true where id='${product}'`);
const enabled = (await db.query(`select is_active, selling_price::text price from public.products where id='${product}'`)).rows[0];
assert.equal(enabled.is_active, true, 'zero stock does not block Product Status');
assert.equal(enabled.price, '80.00', 'enabling does not change the selling price');
await db.exec(`update public.products set is_active=false where id='${product}'`);
await asUser(mainMgr, async () => {
  await db.query(
    `select public.initialize_main_branch_inventory('[{"product_id":"${product}","quantity":12}]'::jsonb, 'open')`,
  );
});

const afterOpening = (await db.query(`select is_active, selling_price::text price from public.products where id='${product}'`)).rows[0];
assert.equal(afterOpening.is_active, false, 'opening stock does not change Product Status');
assert.equal(afterOpening.price, '80.00');

await db.exec(
  `insert into public.products(id,name,sku,selling_price,is_active)
   values ('${created}','Buffalo','BUF',70,false)`,
);
await asUser(mainMgr, async () => {
  await db.query(`select public.configure_product_variants($1, $2::jsonb)`, [
    created,
    JSON.stringify([
      { name: 'With Rice', default_price: '80.00', is_active: true },
      { name: 'W/o Rice', default_price: '70.00', is_active: true },
    ]),
  ]);
  await db.query(`select public.configure_branch_products($1, $2::jsonb)`, [
    sm1,
    JSON.stringify([{ product_id: created, selling_price: '70.00', is_active: true }]),
  ]);
  await db.query(`select public.configure_branch_products($1, $2::jsonb)`, [
    sm2,
    JSON.stringify([{ product_id: created, selling_price: '88.00', is_active: true }]),
  ]);
  await db.query(`select public.configure_branch_product_variants($1, $2, $3::jsonb)`, [
    sm1,
    created,
    JSON.stringify([
      { name: 'With Rice', selling_price: '80.00', is_active: true },
      { name: 'W/o Rice', selling_price: '70.00', is_active: true },
    ]),
  ]);
  await db.query(`select public.configure_branch_product_variants($1, $2, $3::jsonb)`, [
    sm2,
    created,
    JSON.stringify([
      { name: 'With Rice', selling_price: '80.00', is_active: true },
      { name: 'W/o Rice', selling_price: '70.00', is_active: true },
    ]),
  ]);
});

const catalogs = (
  await db.query(
    `select branch_id, selling_price from public.branch_products where product_id=$1 order by branch_id`,
    [created],
  )
).rows;
assert.equal(catalogs.length, 2);
assert.equal(Number(catalogs.find((row) => row.branch_id === sm1).selling_price), 70);
assert.equal(Number(catalogs.find((row) => row.branch_id === sm2).selling_price), 88);

const variants = (
  await db.query(
    `select name, selling_price from public.branch_product_variants where product_id=$1 and branch_id=$2 order by name`,
    [created, sm1],
  )
).rows;
assert.equal(variants.length, 2);
assert.equal(variants[0].name, 'W/o Rice');
assert.equal(Number(variants[0].selling_price), 70);
assert.equal(variants[1].name, 'With Rice');
assert.equal(Number(variants[1].selling_price), 80);

assert.equal(
  (await db.query(`select is_active from public.products where id='${created}'`)).rows[0].is_active,
  false,
);

await db.close();
console.log('Product create tests passed: variant prices, both branch catalogs, status independent of opening stock.');
