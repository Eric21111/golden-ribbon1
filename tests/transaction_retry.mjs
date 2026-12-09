// Transaction safety of retries. A stock write whose result is not known is retried with the SAME key and payload (also after
// an app restart), and the server answers a repeated key with what it already did, so stock never moves twice. Proven on the
// real migrations (PGlite) for Send Stock, Main waste, transfer arrival and return receipt, including "the server committed but
// the app timed out" and "the app was restarted". Opening Stock has no key on the server: its client check is proven instead.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

import { loadTs } from './_load_ts.mjs';

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------- 1. unanswered vs answered errors (what decides the key)
{
  const { isUncertainWriteError } = loadTs('src/lib/errors.ts');
  // no answer / not known: keep the key
  assert.equal(isUncertainWriteError({ message: 'TypeError: Failed to fetch', code: '' }), true, 'no connection');
  assert.equal(isUncertainWriteError(new TypeError('Network request failed')), true);
  assert.equal(isUncertainWriteError(Object.assign(new Error('x'), { name: 'RequestTimeout' })), true, 'the app stopped waiting');
  assert.equal(isUncertainWriteError({ message: 'AbortError: signal is aborted', code: '' }), true);
  assert.equal(isUncertainWriteError({ message: '<html>502 Bad Gateway</html>' }), true, 'a proxy page (postgrest-js: message only, no code)');
  assert.equal(isUncertainWriteError({ message: 'An invalid response was received from the upstream server' }), true, 'a gateway JSON without a database code');
  assert.equal(isUncertainWriteError(new Error('Please retry to confirm whether the waste was saved.')), true, 'no data came back');
  assert.equal(isUncertainWriteError(Object.assign(new TypeError('socket hang up'), { code: 'ECONNRESET' })), true, 'a transport code is not an answer');
  assert.equal(isUncertainWriteError({ message: 'x', code: 'ABORT_ERR' }), true);
  // a definite answer: the request was not applied (rolled back or refused), a new key is safe
  assert.equal(isUncertainWriteError({ message: 'Insufficient Main stock.', code: 'P0001' }), false);
  assert.equal(isUncertainWriteError({ message: 'could not serialize access', code: '40001' }), false, 'rolled back');
  assert.equal(isUncertainWriteError({ message: 'canceling statement due to statement timeout', code: '57014' }), false, 'rolled back');
  assert.equal(isUncertainWriteError({ message: 'permission denied', code: '42501' }), false);
  assert.equal(isUncertainWriteError({ message: 'JWT expired', code: 'PGRST301' }), false, 'refused before running');
  // postgrest-js never retries an RPC (POST) by itself, so the app's retry is the only one
  assert.match(read('node_modules/@supabase/postgrest-js/dist/index.cjs'), /const RETRYABLE_METHODS = \[\s*"GET",\s*"HEAD",\s*"OPTIONS"\s*\];/);
  console.log('1. unanswered requests (keep the key) vs definite answers (new key is safe): ok');
}

// ---------------------------------------------------------------- the database
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key, email text);
  create function auth.uid() returns uuid language sql as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema public, auth to authenticated;
  grant execute on function auth.uid() to authenticated;
`);
for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
  await db.exec(read(`supabase/migrations/${file}`).replace(/create extension if not exists pgcrypto;/g, ''));
}
const id = (n) => `63000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const manager = id(1);
const otherManager = id(2);
const cashier = id(3);
const main = id(10);
const booth = id(11);
await db.exec(`
  insert into auth.users values ('${manager}','m@t'),('${otherManager}','m2@t'),('${cashier}','c@t');
  insert into public.branches(id,name,code,is_main_branch,is_active,receiving_mode) values
    ('${main}','Main','MAIN-RT',true,true,'counted'),
    ('${booth}','Booth','BOOTH-RT',false,true,'cashier_confirm');
  insert into public.profiles(id,full_name,role,branch_id) values
    ('${manager}','Main Manager','manager','${main}'),
    ('${otherManager}','Second Manager','manager','${main}'),
    ('${cashier}','Cashier','cashier','${booth}');
`);
const asUser = async (userId, work) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try { return await work(); } finally { await db.exec('reset role'); }
};
const rice = await asUser(manager, () => db.query(`select * from public.create_inventory_product('Rice','RICE-RT',null,'keep_at_branch')`)).then((r) => r.rows[0]);
const onHand = async (branch) => {
  const row = (await db.query(`select quantity_on_hand from public.branch_inventory where branch_id=$1 and product_id=$2`, [branch, rice.id])).rows[0];
  return row ? Number(row.quantity_on_hand) : 0;
};

// ---------------------------------------------------------------- 2. Opening Stock: NO key on the server, so the client checks
{
  const opening = () => asUser(manager, () => db.query(`select public.initialize_main_branch_inventory($1::jsonb, 'opening')`, [JSON.stringify([{ product_id: rice.id, quantity: '40' }])]));
  await opening();
  assert.equal(await onHand(main), 40);
  // what a blind retry after a committed-but-unanswered save would do: the server ADDS it again (as an adjustment)
  await opening();
  assert.equal(await onHand(main), 80, 'Opening Stock is not idempotent on the server: a retry doubles the stock');
  await asUser(manager, () => db.query(`select public.record_main_inventory_waste($1, 40, 80, 'test reset', 'reset-opening-00000001')`, [rice.id]));
  assert.equal(await onHand(main), 40);
  // so the app never re-sends an unanswered save; it compares on-hand before / after first
  const { classifyOpeningResult } = loadTs('src/features/inventory/openingStockCheck.ts');
  const snapshot = [{ productId: 'a', name: 'A', before: 5, quantity: 10 }, { productId: 'b', name: 'B', before: 0, quantity: 2.5 }];
  assert.equal(classifyOpeningResult(snapshot, new Map([['a', 15], ['b', 2.5]])), 'saved', 'every product moved by what was entered');
  assert.equal(classifyOpeningResult(snapshot, new Map([['a', 5], ['b', 0]])), 'not_saved', 'nothing moved: safe to confirm again');
  assert.equal(classifyOpeningResult(snapshot, new Map([['a', 15], ['b', 0]])), 'unclear', 'one request is all or nothing');
  assert.equal(classifyOpeningResult(snapshot, new Map([['a', 12], ['b', 2.5]])), 'unclear', 'another change in the meantime');
  assert.equal(classifyOpeningResult(snapshot, new Map([['a', 15]])), 'unclear', 'a product missing from the refresh');
  const setup = read('src/features/inventory/InventorySetupScreen.tsx');
  assert.match(setup, /onError: \(error\) => \{\s*if \(isUncertainWriteError\(error\)\) setOpeningCheck\(snapshot\);/);
  assert.match(setup, /label=\{openingCheck \? 'Check result' : 'Confirm'\}/, 'no "Retry" that would send it again');
  assert.match(setup, /onPress=\{openingCheck \? \(\) => void checkOpeningResult\(\) : confirmReview\}/);
  console.log('2. Opening Stock: server adds again on a repeat (needs a migration for a key); the app checks on-hand instead of retrying: ok');
}
await asUser(manager, () => db.query(`select public.set_product_status($1, true)`, [rice.id]));

// ---------------------------------------------------------------- the device store, with a storage that survives "restarts"
const disk = new Map();
globalThis.localStorage = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
};
const startApp = () => loadTs('src/stores/pendingWriteStore.ts', {
  'expo-sqlite/localStorage/install': {},
  zustand: require('zustand'),
  'zustand/middleware': require('zustand/middleware'),
});
const scope = { userId: manager, branchId: main };

// ---------------------------------------------------------------- 3. Send Stock: committed, unanswered, app restarted, retried
{
  const send = (payload) => asUser(manager, () => db.query(
    `select public.send_stock_transfer($1, $2::jsonb, $3, $4) id`,
    [payload.destinationBranchId, JSON.stringify(payload.items), payload.notes, payload.idempotencyKey],
  )).then((r) => r.rows[0].id);
  const payload = { destinationBranchId: booth, items: [{ product_id: rice.id, quantity_sent: '5' }], notes: 'retry', idempotencyKey: 'retry-transfer-000001' };

  let app = startApp();
  // the screen saves the request BEFORE sending it
  app.usePendingWriteStore.getState().save({ kind: 'send-stock', ...scope, payload, destinationName: 'Booth', savedAt: new Date().toISOString() });
  const first = await send(payload); // the server commits ...
  // ... but the app never hears back (timeout) and is closed
  app = startApp();
  const recovered = app.pendingSendStockFor(app.usePendingWriteStore.getState().entries, scope);
  assert.ok(recovered, 'after a restart the unconfirmed transfer is offered again');
  assert.deepEqual(recovered.payload, payload, 'with its exact payload and key');
  assert.equal(app.pendingSendStockFor(app.usePendingWriteStore.getState().entries, { userId: otherManager, branchId: main }), null, 'another account never sees it');
  assert.equal(app.pendingSendStockFor(app.usePendingWriteStore.getState().entries, { userId: manager, branchId: booth }), null, 'another branch never sees it');
  const retried = await send(recovered.payload);
  assert.equal(retried, first, 'the retry returns the transfer already made');
  assert.equal(await onHand(main), 35, 'Main is deducted once (40 - 5)');
  assert.equal(Number((await db.query(`select count(*)::int n from public.stock_transfers`)).rows[0].n), 1, 'one transfer');
  app.usePendingWriteStore.getState().clear(app.pendingWriteKey({ kind: 'send-stock', ...scope }));
  assert.equal(startApp().pendingSendStockFor(startApp().usePendingWriteStore.getState().entries, scope), null, 'answered: gone, also after a restart');
  // a changed request under an old key is refused, never applied as a different transfer
  await assert.rejects(() => send({ ...payload, notes: 'changed notes' }));
  assert.equal(await onHand(main), 35);

  // ---------------------------------------------------------------- 4. Arrival: same key twice adds the stock once
  const arrive = (key) => asUser(cashier, () => db.query(`select public.confirm_shipment_arrival($1, $2) status`, [first, key])).then((r) => r.rows[0].status);
  const status = await arrive('retry-arrival-0000001');
  assert.equal(await onHand(booth), 5);
  assert.equal(await arrive('retry-arrival-0000001'), status, 'the same key returns the result already made');
  assert.equal(await onHand(booth), 5, 'stock added once');
  await assert.rejects(() => arrive('retry-arrival-0000002'), /already been received|not pending/i, 'a new key cannot receive it twice either');
  assert.equal(await onHand(booth), 5);
  console.log('3-4. Send Stock (commit + timeout + restart + retry) and Arrival: stock moved once: ok');
}

// ---------------------------------------------------------------- 5. Main waste: committed, unanswered, app restarted, retried
{
  const record = (request) => asUser(manager, () => db.query(
    `select public.record_main_inventory_waste($1, $2, $3, $4, $5) id`,
    [request.p_product_id, request.p_quantity, request.p_expected_on_hand, request.p_reason, request.p_key],
  )).then((r) => r.rows[0].id);
  let app = startApp();
  const { sendMainWaste } = loadTs('src/features/inventory/mainWasteWrite.ts', {
    '@/stores/pendingWriteStore': app,
    '@/services/stockCorrectionService': { recordMainInventoryWaste: () => Promise.resolve('unused') },
  });
  const request = { p_product_id: rice.id, p_quantity: 3, p_expected_on_hand: 35, p_reason: 'Spoiled', p_key: 'retry-main-waste-0001' };
  let committedId = null;
  // the server commits, then the app gives up waiting
  const result = await sendMainWaste(request, scope, 'Rice', async (r) => {
    committedId = await record(r);
    throw Object.assign(new Error('timed out'), { name: 'RequestTimeout' });
  });
  assert.equal(result.status, 'unconfirmed');
  assert.equal(await onHand(main), 32);
  // the app is closed and opened again
  app = startApp();
  const [recovered] = app.pendingMainWastesFor(app.usePendingWriteStore.getState().entries, scope);
  assert.deepEqual(recovered.request, request, 'the exact request and key survive the restart');
  assert.equal(app.pendingMainWastesFor(app.usePendingWriteStore.getState().entries, { userId: otherManager, branchId: main }).length, 0, 'scoped to the account');
  const retry = loadTs('src/features/inventory/mainWasteWrite.ts', {
    '@/stores/pendingWriteStore': app,
    '@/services/stockCorrectionService': { recordMainInventoryWaste: () => Promise.resolve('unused') },
  });
  let retriedId = null;
  const second = await retry.sendMainWaste(recovered.request, scope, 'Rice', async (r) => { retriedId = await record(r); });
  assert.equal(second.status, 'saved');
  assert.equal(retriedId, committedId, 'the retry returns the record already made');
  assert.equal(await onHand(main), 32, 'the waste is taken once');
  assert.equal(app.pendingMainWastesFor(app.usePendingWriteStore.getState().entries, scope).length, 0, 'answered: forgotten');
  // a definite refusal forgets it (nothing was recorded) and a new key is then safe
  const refused = await retry.sendMainWaste({ ...request, p_key: 'retry-main-waste-0002', p_expected_on_hand: 999 }, scope, 'Rice', record);
  assert.equal(refused.status, 'rejected');
  assert.equal(app.pendingMainWastesFor(app.usePendingWriteStore.getState().entries, scope).length, 0);
  assert.equal(await onHand(main), 32);
  console.log('5. Main waste (commit + timeout + restart + retry): taken once; refusal forgotten: ok');
}

// ---------------------------------------------------------------- 6. Return receipt: same key twice counts once
{
  const shift = await asUser(cashier, () => db.query('select public.start_cashier_shift() id')).then((r) => r.rows[0].id);
  assert.ok(shift);
  const created = await asUser(cashier, () => db.query('select public.create_stock_return($1::jsonb,$2,$3) id', [
    JSON.stringify([{ product_id: rice.id, quantity_returned: '2' }]), null, 'retry-return-create-01',
  ])).then((r) => r.rows[0].id);
  const items = (await db.query('select id from public.stock_return_items where stock_return_id=$1', [created])).rows;
  const receive = (key) => asUser(manager, () => db.query("select public.receive_stock_return($1,$2::jsonb,null,$3) status", [
    created, JSON.stringify([{ stock_return_item_id: items[0].id, quantity_received: 1 }]), key,
  ])).then((r) => r.rows[0].status);
  const status = await receive('retry-return-receive-1');
  const discrepancies = async () => Number((await db.query('select count(*)::int n from public.return_discrepancies where stock_return_id=$1', [created])).rows[0].n);
  const movements = async () => Number((await db.query(`select count(*)::int n from public.inventory_movements where reference_id=$1`, [created])).rows[0].n);
  const [d1, m1] = [await discrepancies(), await movements()];
  assert.equal(await receive('retry-return-receive-1'), status, 'the same key returns the receipt already made');
  assert.equal(await discrepancies(), d1, 'no second discrepancy');
  assert.equal(await movements(), m1, 'no second stock movement');
  await assert.rejects(() => receive('retry-return-receive-2'), /already been received/i, 'a new key cannot receive it twice');
  console.log('6. Return receipt: counted once: ok');
}

// ---------------------------------------------------------------- 7. the screens use it
{
  const transfer = read('src/features/transfers/CreateTransferScreen.tsx');
  const sendNow = transfer.slice(transfer.indexOf('const sendNow = '), transfer.indexOf('const discardPending = '));
  assert.ok(sendNow.indexOf('usePendingWriteStore.getState().save(') < sendNow.indexOf('mutation.mutate(payload'), 'saved BEFORE it is sent');
  assert.match(sendNow, /if \(isUncertainWriteError\(error\)\) \{\s*setUnconfirmed\(true\);\s*setRecoveryError\(TRANSFER_UNCONFIRMED_MESSAGE\);\s*return;\s*\}/, 'unanswered: keep it');
  assert.match(sendNow, /usePendingWriteStore\.getState\(\)\.clear\(pendingKey\);\s*setUnconfirmed\(false\);\s*setRecoveryError\(null\);\s*requestKey\.current = makeIdempotencyKey\('send'\);/, 'a new key only after a definite answer');
  assert.match(transfer, /unconfirmed && pendingSend\s*\? sendNow\(pendingSend\.payload, pendingSend\.destinationName\)/, 'a retry sends the saved payload');
  assert.match(transfer, /Boolean\(pendingSend\) \|\|\s*!selectedBranchId/, 'no new transfer while one is unconfirmed');
  assert.match(transfer, /<UnconfirmedChangeCard\s*title="Unconfirmed transfer"/, 'offered again after a restart');
  const waste = read('src/features/inventory/MainInventoryWasteSheet.tsx');
  assert.match(waste, /const request: MainInventoryWasteRequest = pending \?\? \{/, 'a retry sends the saved request');
  assert.match(waste, /const result = await sendMainWaste\(request, scope, item\.product\.name\);/);
  const mainWaste = read('src/features/inventory/mainWasteWrite.ts');
  assert.ok(mainWaste.indexOf('store.save(') < mainWaste.indexOf('await send(request)'), 'saved BEFORE it is sent');
  assert.match(read('app/(manager)/manager/inventory/index.tsx'), /\{isMain \? <PendingMainWasteCards \/> : null\}/, 'offered again after a restart');
  const receipt = read('src/features/returns/ReceiveReturnScreen.tsx');
  assert.match(receipt, /onError: \(error\) => setUnconfirmed\(isUncertainWriteError\(error\)\)/);
  const incoming = read('app/(cashier)/cashier/incoming.tsx');
  assert.equal((incoming.match(/if \(!isUncertainWriteError\(error\)\) keysRef\.current\.delete\(transferId\);/g) ?? []).length, 2);
  assert.match(read('src/features/pos/BranchStockActions.tsx'), /const request =\s*pending \?\?/);
  console.log('7. screens: saved before sending, retried unchanged, offered after a restart: ok');
}

console.log('transaction_retry: ALL PASS (server checked on PGlite; not a device test)');
