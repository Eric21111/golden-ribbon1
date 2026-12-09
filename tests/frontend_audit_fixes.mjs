// Frontend audit fixes (#1-#12, #14). Behaviour where it can be run here, source checks for the rest:
//  1. Local purchase: the request is saved with its key BEFORE it is sent, survives an app restart for the same cashier and branch
//     only, and a retry after "the server committed but the app timed out" adds the stock once (real migrations on PGlite). Also
//     documents the server rule the app has to work around (same key, different lines: the server returns the first purchase).
//  2. End Shift: typed counts are kept per shift until the remittance is saved; old drafts are dropped.
//  3. useSheetGuard: every way of closing a form sheet asks before typed input is lost and never closes during a save.
//  4. The screens are wired to all of the above.
// Not a device test: nothing here taps a real screen.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

import { loadTs } from './_load_ts.mjs';

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------- device storage that survives "restarts"
const disk = new Map();
globalThis.localStorage = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
};
const startApp = () =>
  loadTs('src/stores/pendingWriteStore.ts', {
    'expo-sqlite/localStorage/install': {},
    zustand: require('zustand'),
    'zustand/middleware': require('zustand/middleware'),
  });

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
const id = (n) => `64000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [cashier, otherCashier] = [id(1), id(2)];
const [main, sm1] = [id(10), id(11)];
const [water, coke] = [id(20), id(21)];
await db.exec(`
  insert into auth.users values ('${cashier}','c@t'),('${otherCashier}','c2@t');
  insert into public.branches(id,name,code,is_main_branch,is_active,receiving_mode) values
    ('${main}','Main','MAIN-FA',true,true,'counted'),
    ('${sm1}','SM 1','SM1-FA',false,true,'cashier_confirm');
  insert into public.profiles(id,full_name,role,branch_id) values
    ('${cashier}','Cashier','cashier','${sm1}'),
    ('${otherCashier}','Other Cashier','cashier','${sm1}');
  insert into public.products(id,name,sku,selling_price,is_active,inventory_mode,closing_stock_behavior,is_non_returnable) values
    ('${water}','Bottled Water','WATER-FA',20,true,'piece_stock','keep_at_branch',true),
    ('${coke}','Coke Mismo','COKE-FA',55,true,'piece_stock','keep_at_branch',true);
  insert into public.branch_products(branch_id,product_id,selling_price,is_active) values
    ('${sm1}','${water}',20,true),('${sm1}','${coke}',55,true);
  insert into public.branch_inventory(branch_id,product_id,quantity_on_hand) values
    ('${sm1}','${water}',10),('${sm1}','${coke}',4);
  update public.products set product_category = 'drinks' where id in ('${water}','${coke}');
`);
const asUser = async (userId, work) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await work();
  } finally {
    await db.exec('reset role');
  }
};
const stock = async (product) =>
  Number((await db.query('select quantity_on_hand q from public.branch_inventory where branch_id=$1 and product_id=$2', [sm1, product])).rows[0]?.q ?? 0);
const record = (entry) =>
  asUser(cashier, () =>
    db.query('select public.record_branch_local_purchase($1::jsonb,$2,$3) ref', [
      JSON.stringify(entry.lines.map(({ product_id, quantity }) => ({ product_id, quantity }))),
      entry.notes,
      entry.idempotencyKey,
    ]),
  ).then((r) => r.rows[0].ref);

// ---------------------------------------------------------------- 1. Local purchase: commit, timeout, restart, retry
{
  const scope = { userId: cashier, branchId: sm1 };
  const entry = {
    kind: 'local-purchase',
    ...scope,
    lines: [
      { product_id: water, quantity: '3', name: 'Bottled Water', sku: 'WATER-FA', stock_unit_code: null, category: 'drinks' },
      { product_id: coke, quantity: '2', name: 'Coke Mismo', sku: 'COKE-FA', stock_unit_code: null, category: 'drinks' },
    ],
    notes: 'supplier run',
    idempotencyKey: 'audit-local-purchase-000001',
    savedAt: new Date().toISOString(),
  };
  let app = startApp();
  app.usePendingWriteStore.getState().save(entry); // saved BEFORE sending
  const first = await record(entry); // the server commits ...
  // ... the app never hears back and is closed
  app = startApp();
  const recovered = app.pendingLocalPurchaseFor(app.usePendingWriteStore.getState().entries, scope);
  assert.ok(recovered, 'after a restart the unconfirmed purchase is offered again');
  assert.deepEqual(recovered.lines, entry.lines, 'with its exact lines (and the names the screen shows)');
  assert.equal(recovered.idempotencyKey, entry.idempotencyKey, 'and its key');
  assert.equal(app.pendingLocalPurchaseFor(app.usePendingWriteStore.getState().entries, { userId: otherCashier, branchId: sm1 }), null, 'another cashier never sees it');
  assert.equal(app.pendingLocalPurchaseFor(app.usePendingWriteStore.getState().entries, { userId: cashier, branchId: main }), null, 'another branch never sees it');
  assert.equal(await record(recovered), first, 'the retry returns the purchase already made');
  assert.equal(await stock(water), 13, 'water added once (10 + 3)');
  assert.equal(await stock(coke), 6, 'coke added once (4 + 2)');
  app.usePendingWriteStore.getState().clear(app.pendingWriteKey({ kind: 'local-purchase', ...scope }));
  assert.equal(startApp().pendingLocalPurchaseFor(startApp().usePendingWriteStore.getState().entries, scope), null, 'answered: gone, also after a restart');
  // one at a time per cashier and branch, next to a Send Stock / Main waste of the same person
  assert.equal(app.pendingWriteKey({ kind: 'local-purchase', ...scope }), `local-purchase:${cashier}:${sm1}`);

  // BACKEND DEPENDENCY (documented, not changed): the server answers a repeated key with the first purchase even when the lines
  // differ. Nothing is added, but nothing tells the app either. The screen therefore locks the lines of a sent purchase and only
  // shows the lines of the request the server confirmed.
  const changed = { ...entry, lines: [{ ...entry.lines[0], quantity: '9' }] };
  assert.equal(await record(changed), first, 'same key, different lines: the first purchase comes back');
  assert.equal(await stock(water), 13, 'and nothing is added');
  console.log('1. Local purchase (commit + timeout + restart + retry): stock added once; scoped to cashier and branch: ok');
}

// ---------------------------------------------------------------- 2. End Shift drafts
{
  const draft = loadTs('src/features/shifts/closeDraft.ts', { 'expo-sqlite/localStorage/install': {} });
  assert.equal(draft.readCloseDraft('shift-1'), null);
  draft.saveCloseDraft('shift-1', { actualCash: '1500', actualGcash: '', counts: { p1: { actualRemaining: '4', wasteQuantity: '1' } } });
  draft.saveCloseDraft('shift-2', { cash: '20', gcash: '', selected: ['p2'], waste: {} });
  // a "restart": read again from storage
  const again = loadTs('src/features/shifts/closeDraft.ts', { 'expo-sqlite/localStorage/install': {} });
  assert.deepEqual(again.readCloseDraft('shift-1'), { actualCash: '1500', actualGcash: '', counts: { p1: { actualRemaining: '4', wasteQuantity: '1' } } });
  assert.deepEqual(again.readCloseDraft('shift-2').selected, ['p2'], 'one draft per shift');
  again.clearCloseDraft('shift-1');
  assert.equal(again.readCloseDraft('shift-1'), null, 'cleared once the remittance is saved');
  assert.ok(again.readCloseDraft('shift-2'), 'other shifts untouched');
  // drafts older than three days are dropped on the next save
  const stored = JSON.parse(disk.get('golden-ribbon-shift-close-drafts'));
  stored['shift-2'].savedAt = Date.now() - 4 * 24 * 60 * 60 * 1000;
  disk.set('golden-ribbon-shift-close-drafts', JSON.stringify(stored));
  again.saveCloseDraft('shift-3', { cash: '1' });
  assert.equal(again.readCloseDraft('shift-2'), null, 'an old draft is dropped');
  again.clearCloseDraft('shift-3');
  assert.equal(disk.has('golden-ribbon-shift-close-drafts'), false, 'nothing left behind');
  // unreadable storage never breaks End Shift
  disk.set('golden-ribbon-shift-close-drafts', '{not json');
  assert.equal(again.readCloseDraft('shift-1'), null);
  disk.delete('golden-ribbon-shift-close-drafts');
  console.log('2. End Shift drafts: kept per shift, cleared after saving, old ones dropped: ok');
}

// ---------------------------------------------------------------- 3. useSheetGuard
{
  const dialogs = [];
  let open = false;
  const guardHook = loadTs('src/hooks/useSheetGuard.ts', {
    react: {
      useState: () => [open, (value) => { open = value; }],
      useRef: (initial) => ({ current: initial }),
      useCallback: (fn) => fn,
    },
    '@/lib/confirmAction': { confirmAction: (title, message, action, labels) => dialogs.push({ title, action, labels }) },
    '@/features/products/wizardGuards': loadTs('src/features/products/wizardGuards.ts'),
  });
  const sheet = guardHook.useSheetGuard();
  sheet.show();
  assert.equal(open, true);
  sheet.requestClose(); // nothing typed: closes
  assert.equal(open, false);
  assert.equal(dialogs.length, 0);

  sheet.show();
  sheet.onGuardChange({ dirty: true, busy: true });
  sheet.requestClose(); // a save in flight: stays, no dialog
  assert.equal(open, true);
  assert.equal(dialogs.length, 0);

  sheet.onGuardChange({ dirty: true, busy: false });
  sheet.requestClose(); // typed input: asks first
  assert.equal(open, true);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].title, 'Discard changes?');
  assert.equal(dialogs[0].labels.tone, 'danger');
  dialogs[0].action(); // Discard
  assert.equal(open, false);

  sheet.show(); // a new opening starts clean
  sheet.requestClose();
  assert.equal(open, false);
  assert.equal(dialogs.length, 1);
  console.log('3. sheet guard: closes when clean, asks when typed, never during a save: ok');
}

// ---------------------------------------------------------------- 4. the screens
{
  const lp = read('app/(cashier)/cashier/local-purchase.tsx');
  const send = lp.slice(lp.indexOf('const send = async'), lp.indexOf('const confirmNew = () => {'));
  assert.ok(send.indexOf('store.save(entry);') < send.indexOf('await recordBranchLocalPurchase('), 'saved before it is sent');
  assert.match(send, /if \(isUncertainWriteError\(failure\)\) \{\s*setError\(LOCAL_PURCHASE_UNCONFIRMED_MESSAGE\);/, 'no answer: kept, never shown as a failure');
  assert.match(send, /\} else \{\s*store\.clear\(key\);/, 'a definite refusal forgets it');
  assert.match(lp, /idempotencyKey: makeIdempotencyKey\('local-purchase'\)/, 'a new key only for a new purchase');
  assert.equal(lp.split("makeIdempotencyKey('local-purchase')").length - 1, 1);
  const locked = lp.slice(lp.indexOf('if (pending) {'), lp.indexOf('if (reviewing) {'));
  assert.ok(locked.includes('notesLocked') && locked.includes('canEdit={false}') && locked.includes('confirmLabel="Retry"'), 'a saved purchase is read-only with only Retry');
  assert.ok(locked.includes('lines={purchaseLines(pending)}'), 'it shows the saved lines, not what is typed now');
  assert.match(lp, /dirty: !pending && !recorded && /, 'a saved purchase is kept, so leaving it does not ask to discard');

  const modal = read('src/features/stock/QuantityDoneModal.tsx');
  assert.match(modal, /<ScrollView style=\{styles\.scroll\}/, 'the lines scroll');
  assert.ok(modal.indexOf('</ScrollView>') < modal.indexOf('<ManagerActionButton label={doneLabel} onPress={onDone} />'), 'Done is outside the scroll, always visible');
  assert.match(modal, /onRequestClose=\{onDone\}/, 'Android back finishes like Done');
  assert.match(modal, /useSafeAreaInsets\(\)/, 'kept inside the safe area');

  const dash = read('app/(cashier)/cashier/dashboard.tsx');
  assert.match(dash, /if \(result\.status === 'reconciled'\) \{\s*clearCloseDraft\(shiftId\);/);
  // End Shift / Pending Remittance: the shift is already closed for sales, so there is no back button; only the title
  assert.match(dash, /<ManagerScreenHeader title=\{shiftQuery\.data \? 'End Shift' : 'Pending Remittance'\} hideMenu \/>/);
  const endShiftPage = dash.slice(dash.indexOf('if (pendingPreview && '), dash.indexOf('  return (\n    <Screen\n      backgroundColor="#FFFFFF"\n      edges={[\'top\']}\n      refreshing'));
  assert.ok(endShiftPage.length > 0);
  assert.doesNotMatch(endShiftPage, /showBack|onBack=/, 'no back button anywhere on the End Shift page');
  // removing the screen (Android back when it is not the bottom of the stack, a gesture) waits while the remittance is saving
  assert.match(dash, /useLeaveGuard\(\{ dirty: false, busy: remittancePending \}\);/);
  assert.ok(dash.indexOf('useLeaveGuard({') < dash.indexOf('if (pendingPreview && '), 'the guard is a hook above every early return');
  assert.ok(read('src/features/shifts/SelectedReturnCloseForm.tsx').includes('saveCloseDraft(preview.shift_id, { cash, gcash, selected: [...selected], waste } satisfies ReturnCloseDraft);'));

  const incoming = read('app/(cashier)/cashier/incoming.tsx');
  assert.match(incoming, /isUncertainWriteError\(arrival\.error\)\s*\? ARRIVAL_UNCONFIRMED_MESSAGE/, 'an unanswered arrival is not shown as a failure');
  assert.match(incoming, /isUncertainWriteError\(issue\.error\)\s*\? REPORT_UNCONFIRMED_MESSAGE/);

  const correction = read('app/(cashier)/cashier/correct-stock.tsx');
  assert.match(correction, /<UnconfirmedChangeCard\s+title="Unconfirmed stock correction"/, 'the same card as every other unconfirmed change');
  assert.doesNotMatch(correction, /\['40001'/, 'decided by isUncertainWriteError, not a fixed list');

  for (const form of ['ChangeNameForm', 'ChangePasswordForm', 'ChangeEmailForm']) {
    const src = read(`src/features/profile/${form}.tsx`);
    assert.doesNotMatch(src, /setTimeout\(/, `${form}: no delayed close`);
    assert.match(src, /onGuardChange\?\.\(\{ dirty/, `${form}: reports typed input and a save in flight`);
  }
  const pin = read('src/features/profile/ChangePasswordForm.tsx');
  assert.ok(pin.indexOf('if (onSuccess) {') < pin.indexOf("reset({ current_password: '', new_password: '', confirm_password: '' });"), 'no reset to an empty step 1 before the sheet closes');

  const alertStore = read('src/stores/alertStore.ts');
  assert.match(alertStore, /danger: the action failed/);
  console.log('4. screens wired: ok');
}

// ---------------------------------------------------------------- 5. End Shift: what a removal of the screen does (Android back)
{
  // The dashboard is usually the bottom of the cashier stack: Android back there leaves the app (the screen is not removed, the
  // draft stays on the device). When another screen is under it, back removes it: that goes through beforeRemove.
  let listener = null;
  const dialogs = [];
  const navigation = { addListener: (event, fn) => { assert.equal(event, 'beforeRemove'); listener = fn; return () => {}; }, dispatch() {} };
  const refs = [];
  let refIndex = 0;
  const guardModule = loadTs('src/hooks/useLeaveGuard.ts', {
    'expo-router': { useNavigation: () => navigation },
    react: {
      useRef: (initial) => { const i = refIndex++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
      useEffect: (fn) => { fn(); },
    },
    '@/lib/confirmAction': { confirmAction: (title) => dialogs.push(title) },
    '@/features/products/wizardGuards': loadTs('src/features/products/wizardGuards.ts'),
  });
  const removal = () => { let prevented = false; listener({ preventDefault: () => { prevented = true; }, data: { action: {} } }); return prevented; };
  refIndex = 0;
  guardModule.useLeaveGuard({ dirty: false, busy: true });
  assert.equal(removal(), true, 'while the remittance is saving the screen stays');
  assert.equal(dialogs.length, 0, 'without a dialog');
  refIndex = 0;
  guardModule.useLeaveGuard({ dirty: false, busy: false });
  assert.equal(removal(), false, 'otherwise it may go (the typed counts are in the device draft)');
  assert.equal(dialogs.length, 0, 'and nothing asks to discard: nothing is lost');
  console.log('5. End Shift: no back button; a removal waits only while saving: ok');

  // ---------------------------------------------------------------- 6. back to the existing dashboard, never a second one
  // Expo Router v57: dismissTo "dismisses screens until the provided href is reached. If the href is not found, it will instead
  // replace the current screen". So Done pops back to the dashboard under it (its End Shift draft, closePreview and queries are the
  // same instance), and only replaces when there is no dashboard below (e.g. opened from a link): never two dashboards.
  for (const file of ['app/(cashier)/cashier/local-purchase.tsx', 'app/(cashier)/cashier/returns/create.tsx']) {
    const src = read(file);
    assert.doesNotMatch(src, /router\.replace\(/, `${file}: no replace onto the stack`);
    const exits = src.match(/allowLeave\(\);\n\s+(?:useReturnStore\.getState\(\)\.clear\(user\);|setRecorded\(null\);)\n\s+router\.dismissTo\('\/cashier\/dashboard'\);/g) ?? [];
    assert.equal(exits.length, file.endsWith('create.tsx') ? 2 : 1, `${file}: every exit after a confirmed result says it is intended, then pops`);
    assert.match(src, /const \{ allowLeave \} = useLeaveGuard\(\{/);
  }
  // the saved return / purchase is only cleared after the server confirmed it; an unconfirmed one is never touched by Done
  const lpSrc = read('app/(cashier)/cashier/local-purchase.tsx');
  assert.ok(lpSrc.indexOf('store.clear(key);') < lpSrc.indexOf('setRecorded(entry);'), 'the purchase modal only exists after the store entry was cleared on success');
  // behaviour: after allowLeave a removal goes through even if typed quantities are still in state (no "Discard changes?")
  refIndex = 0;
  const { allowLeave } = guardModule.useLeaveGuard({ dirty: true, busy: false });
  allowLeave();
  assert.equal(removal(), false, 'Done / ‹ after a confirmed result leaves without asking');
  assert.equal(dialogs.length, 0);

  // Android hardware back at the bottom of the stack (the dashboard is the root): it would close the app, not remove the screen,
  // so the leave guard never sees it. While the remittance is saving the press is consumed; the subscription is removed after.
  const dash = read('app/(cashier)/cashier/dashboard.tsx');
  assert.match(dash, /useEffect\(\(\) => \{\s*if \(!remittancePending\) return undefined;\s*const subscription = BackHandler\.addEventListener\('hardwareBackPress', \(\) => true\);\s*return \(\) => subscription\.remove\(\);\s*\}, \[remittancePending\]\);/);
  // RN calls back handlers last-registered first and stops at the first `true`: model it to show the navigator never gets it
  const handlers = [];
  const pressBack = () => { for (const handler of [...handlers].reverse()) if (handler()) return 'consumed'; return 'app closes'; };
  handlers.push(() => false); // the navigator at its root: nothing to pop
  assert.equal(pressBack(), 'app closes', 'idle: Android back at the root behaves as usual');
  handlers.push(() => true); // registered when the save starts
  assert.equal(pressBack(), 'consumed', 'saving: the press is consumed, the app stays open until the answer arrives');
  handlers.pop(); // removed when the save ends
  assert.equal(pressBack(), 'app closes', 'after the save: as usual again');
  console.log('6. Local purchase / Returns Done: back to the existing dashboard; root back held only while saving: ok');
}

console.log('frontend_audit_fixes: ALL PASS (store/draft/guard logic + server replay on PGlite; not a device test)');
