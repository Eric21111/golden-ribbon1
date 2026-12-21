import {backdateClosedShiftToYesterday} from './_close_shift_helper.mjs';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
process.on('uncaughtException',e=>{console.error(e.message,e.where??'',e.stack);process.exit(1);});
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema public,auth to authenticated; grant execute on function auth.uid() to authenticated;`);
const target = '20261220090000_unified_rice_egg.sql';
const sql = file => readFileSync('supabase/migrations/' + file, 'utf8').replace(/create extension if not exists pgcrypto;/g, '');
for (const file of readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort()) await db.exec(sql(file));
const rice = 'fe8fd635-afd0-4640-9fb9-41e1329ac580', egg = '9f0a71bf-3eaf-4edb-9a98-18177461f270';
const extraRice = 'd32a5031-4258-4ebc-a012-05524db2e9e1', extraEgg = '82667279-eac5-45de-94cb-7e8974a42f0a';
const boiled = '6bfe9edd-bab8-4435-80bf-2c9584a8d004', fried = '38826eda-7696-4236-a3b3-37c4f1922613';
const branch = '99200000-0000-4000-8000-000000000001', cashier = '99200000-0000-4000-8000-000000000002';
await db.query("insert into branches(id,name,code) values($1,'Booth','TEST')",[branch]);
await db.query("insert into auth.users values($1,'c@test')",[cashier]);
await db.query("insert into profiles(id,full_name,role,branch_id) values($1,'Cashier','cashier',$2)",[cashier,branch]);
for (const [pid,sku,options] of [[rice,'RICE',[]],[egg,'EGG',[]],[extraRice,'EXTRA-RICE',[]],[boiled,'BOILED-EGG',['No rice']],[fried,'SUNNY-SIDE-UP',['No rice']],[extraEgg,'EXTRA-EGG',['Boiled Egg','Fried Egg']]]) {
  await db.query('insert into products(id,name,sku,selling_price,is_active,sell_in_pos) values($1,$2,$2,20,true,$3)',[pid,sku,![egg,rice].includes(pid)]);
  await db.query('insert into branch_products(branch_id,product_id,selling_price) values($1,$2,21)',[branch,pid]);
  for (const name of options) {
    await db.query('insert into product_variants(product_id,name,default_price) values($1,$2,17)',[pid,name]);
    await db.query('insert into branch_product_variants(branch_id,product_id,name,selling_price) values($1,$2,$3,19)',[branch,pid,name]);
  }
}
await db.query('insert into product_stock_uses(product_id,ingredient_product_id,quantity) values($1,$2,1)',[extraRice,rice]);
await db.query("insert into product_stock_uses(product_id,variant_id,ingredient_product_id,quantity) select product_id,id,case when name='Boiled Egg' then $2::uuid else $3::uuid end,1 from product_variants where product_id=$1",[extraEgg,boiled,egg]);
for (const pid of [rice,egg,boiled]) await db.query('insert into branch_inventory(branch_id,product_id,quantity_on_hand) values($1,$2,$3)',[branch,pid,pid===rice?11:10]);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[cashier]);
await db.exec('set role authenticated');
const oldShift = (await db.query('select start_cashier_shift() id')).rows[0].id;
const priorSale = (await db.query("select id from confirm_sale($1,$2::jsonb,21,'prior-rice-sale-00001','standard','cash')",[oldShift,JSON.stringify([{product_id:extraRice,quantity:1}])])).rows[0].id;
await db.exec('set role service_role');
const preview = (await db.query('select begin_verified_cashier_close($1,$2) result',[oldShift,cashier])).rows[0].result;
await db.exec('set role authenticated');
const counts = preview.products.map(p => ({
  product_id:p.product_id,
  actual_remaining:String(p.system_balance_before_waste ?? p.actual_remaining ?? p.expected_remaining),
  waste_quantity:String(p.waste_quantity ?? 0),
}));
await db.query("select finalize_cashier_shift_reconciliation($1,'21',$2::jsonb,'0')",[oldShift,JSON.stringify(counts)]);
await backdateClosedShiftToYesterday(db,oldShift);
const priorRows = () => db.query('select to_jsonb(i) item from sale_items i where sale_id=$1',[priorSale]);
const originalReceipt = (await priorRows()).rows;
assert.equal(originalReceipt[0].item.product_id,extraRice);
await assert.rejects(db.exec(sql(target)), /Reconcile legacy/);
await db.exec('rollback');
await db.query('update branch_inventory set quantity_on_hand=0 where product_id=$1',[boiled]);
await db.exec(sql(target));
assert.deepEqual((await priorRows()).rows,originalReceipt);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[cashier]);
await db.exec('set role authenticated');
const shift = (await db.query('select start_cashier_shift() id')).rows[0].id;
await db.exec('reset role');
const variants = (await db.query('select product_id,id,name,selling_price from branch_product_variants where product_id in ($1,$2)',[rice,egg])).rows;
assert.equal(variants.length,7);
const lines = variants.map(v => ({product_id:v.product_id, variant_id:v.id, quantity:1}));
await db.exec('set role authenticated');
const listed = (await db.query('select product_id,variants from list_cashier_pos_inventory()')).rows;
assert.deepEqual(listed.map(p=>p.product_id).sort(),[rice,egg].sort());
for (const product of listed) {
  for (const option of product.variants) assert.equal(Number(option.sellable_quantity),10);
}
const checkout = () => db.query("select id from confirm_sale($1,$2::jsonb,200,'shared-stock-fixture-000001','standard','cash')",[shift,JSON.stringify(lines)]);
const receipt = await checkout();
assert.deepEqual((await checkout()).rows,receipt.rows);
assert.equal(Number((await db.query('select total_amount from sales where id=$1',[receipt.rows[0].id])).rows[0].total_amount),139);
await db.exec('reset role');
const balances = (await db.query('select product_id,quantity_on_hand from branch_inventory')).rows;
assert.equal(Number(balances.find(b=>b.product_id===rice).quantity_on_hand),8);
assert.equal(Number(balances.find(b=>b.product_id===egg).quantity_on_hand),5);
assert.equal(Number(balances.find(b=>b.product_id===boiled).quantity_on_hand),0);
assert.equal(Number((await db.query('select sum(selling_price) total from branch_product_variants where product_id in ($1,$2)',[rice,egg])).rows[0].total),139);
const main = '99200000-0000-4000-8000-000000000003';
const manager = '99200000-0000-4000-8000-000000000004';
await db.query("insert into branches(id,name,code,is_main_branch) values($1,'Main','MAIN-TEST',true)",[main]);
await db.query("update branches set receiving_mode='cashier_confirm' where id=$1",[branch]);
await db.query("insert into auth.users values($1,'manager@test')",[manager]);
await db.query("insert into profiles(id,full_name,role,branch_id) values($1,'Main Manager','manager',$2)",[manager,main]);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[manager]);
await db.exec('set role authenticated');
await db.query("select initialize_main_branch_inventory($1::jsonb,'Opening count')",[JSON.stringify([{product_id:egg,quantity:100}])]);
const transfer = await db.query("select send_stock_transfer($1,$2::jsonb,null,'shared-stock-transfer-001') id",[branch,JSON.stringify([{product_id:egg,quantity_sent:12,destination_price:21}])]);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[cashier]);
await db.query("select confirm_shipment_arrival($1,'shared-stock-arrival-001')",[transfer.rows[0].id]);
const afterDelivery = (await db.query('select variants from list_cashier_pos_inventory() where product_id=$1',[egg])).rows[0];
for (const option of afterDelivery.variants) assert.equal(Number(option.sellable_quantity),17);
await db.query("select record_branch_stock_action($1,$2,'add',2,17,'Physical count','shared-stock-adjust-001')",[shift,egg]);
const adjusted = (await db.query('select variants from list_cashier_pos_inventory() where product_id=$1',[egg])).rows[0];
for (const option of adjusted.variants) assert.equal(Number(option.sellable_quantity),19);
await db.exec('reset role');
assert.equal(Number((await db.query('select quantity_on_hand from branch_inventory where branch_id=$1 and product_id=$2',[main,egg])).rows[0].quantity_on_hand),88);
await db.close();
console.log('Shared Rice/Egg cutover, branch prices, mixed checkout and safe retry passed.');
