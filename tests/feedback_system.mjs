// Modal / toast / leave-guard behaviour from the feedback audit (C1–L7): the alert queue never replaces an unanswered
// confirmation, the toast is short-lived and non-blocking, every way of leaving a form with typed input asks first, and each
// audit finding is pinned in the source. Unit tests and source checks; not a device test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { loadTs } from './_load_ts.mjs';

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------- M8. the alert queue
{
  const { useAlertStore } = loadTs('src/stores/alertStore.ts', { zustand: require('zustand') });
  const store = useAlertStore.getState;
  const confirm = { kind: 'confirm', tone: 'danger', title: 'Finalize End Shift?', message: 'm', cancelLabel: 'Cancel', confirmLabel: 'Finalize', onConfirm() {} };
  const notice = { kind: 'notice', tone: 'success', title: 'Stock change confirmed', message: 'Stock added.' };
  store().show(confirm);
  store().show(notice);
  assert.equal(store().request, confirm, 'a later notice does not replace the open confirmation');
  assert.equal(store().queue.length, 1);
  store().show({ ...notice });
  assert.equal(store().queue.length, 1, 'the same dialog twice in a row is shown once');
  store().dismiss();
  assert.equal(store().request.title, 'Stock change confirmed', 'it shows once the confirmation is answered');
  store().dismiss();
  assert.equal(store().request, null);
  assert.equal(store().queue.length, 0);
  store().dismiss();
  assert.equal(store().request, null, 'closing with nothing open is harmless');
  // first in, first out; only an identical dialog right behind is dropped (the same one later is shown again)
  const a = { kind: 'notice', tone: 'info', title: 'A', message: 'a' };
  const b = { kind: 'notice', tone: 'info', title: 'B', message: 'b' };
  store().show(a);
  store().show(b);
  store().show({ ...a });
  assert.deepEqual([store().request.title, ...store().queue.map((r) => r.title)], ['A', 'B', 'A']);
  store().dismiss(); store().dismiss(); store().dismiss();
  // a confirmation whose action raises a result: the dialog closes first, then the result shows (GlobalAlertModal order)
  const modal = read('src/components/GlobalAlertModal.tsx');
  assert.match(modal, /const current = request;\s*dismiss\(\);\s*if \(current\?\.kind === 'confirm'\) current\.onConfirm\(\);/);
  let followUpShown = false;
  store().show({ ...confirm, onConfirm: () => { store().show(notice); followUpShown = store().request?.title === notice.title; } });
  const current = store().request;
  store().dismiss();
  current.onConfirm();
  assert.ok(followUpShown, 'the follow-up result shows right after the confirmation closes');
  store().dismiss();
  console.log('M8. alert queue: never replaces an open confirmation, FIFO, consecutive duplicates once, follow-ups after: ok');
}

// ---------------------------------------------------------------- toast
{
  const { useToastStore } = loadTs('src/stores/toastStore.ts', { zustand: require('zustand') });
  const s = useToastStore.getState;
  s().show('Branch created', 'success');
  const first = s().toast;
  s().show('Branch saved', 'success');
  assert.equal(s().toast.message, 'Branch saved', 'the latest replaces the previous one');
  s().hide(first.id);
  assert.equal(s().toast.message, 'Branch saved', 'an old timer cannot hide a newer toast');
  s().hide(s().toast.id);
  assert.equal(s().toast, null);
  const host = read('src/components/ToastHost.tsx');
  assert.match(host, /pointerEvents="box-none"/, 'never blocks the screen');
  assert.match(host, /setTimeout\(\(\) => hide\(toast\.id\), TOAST_DURATION_MS\)/);
  assert.match(host, /accessibilityLiveRegion="polite"/);
  assert.match(host, /AccessibilityInfo\.announceForAccessibility\(toast\.message\)/);
  assert.match(host, /top: insets\.top \+ 8/, 'top of the screen: clear of footers, tab bars and the keyboard');
  assert.match(read('app/_layout.tsx'), /<GlobalAlertModal \/>\s*<ToastHost \/>/);
  console.log('toast: latest wins, auto-hides, non-blocking, announced: ok');
}

// ---------------------------------------------------------------- H2/H3/H4. useLeaveGuard
{
  let listener = null;
  const dispatched = [];
  const confirms = [];
  const navigation = {
    addListener: (name, fn) => {
      assert.equal(name, 'beforeRemove');
      listener = fn;
      return () => {};
    },
    dispatch: (action) => dispatched.push(action),
  };
  const { useLeaveGuard } = loadTs('src/hooks/useLeaveGuard.ts', {
    'expo-router': { useNavigation: () => navigation },
    react: { useEffect: (fn) => fn(), useRef: (value) => ({ current: value }) },
    '@/lib/confirmAction': { confirmAction: (title, message, onConfirm, labels) => confirms.push({ title, onConfirm, labels }) },
    '@/features/products/wizardGuards': { DISCARD_DIALOG: { title: 'Discard changes?', message: 'Your unsaved changes will be lost.', cancel: 'Keep editing', confirm: 'Discard' } },
  });
  const event = () => {
    const e = { prevented: false, preventDefault() { this.prevented = true; }, data: { action: { type: 'GO_BACK' } } };
    return e;
  };
  // review showing: Android back / router.back go back to the edit step
  let backs = 0;
  useLeaveGuard({ review: { active: true, back: () => backs++ }, dirty: true });
  let e = event();
  listener(e);
  assert.ok(e.prevented);
  assert.equal(backs, 1, 'review: back to edit, the screen stays');
  assert.equal(confirms.length, 0);
  // typed input: Discard changes? and only Discard leaves
  useLeaveGuard({ dirty: true });
  e = event();
  listener(e);
  assert.ok(e.prevented);
  assert.equal(confirms.at(-1).title, 'Discard changes?');
  assert.equal(confirms.at(-1).labels.cancel, 'Keep editing');
  assert.equal(dispatched.length, 0);
  confirms.at(-1).onConfirm();
  assert.deepEqual(dispatched.at(-1), { type: 'GO_BACK' }, 'Discard continues the same navigation');
  // a save in flight: stay
  useLeaveGuard({ dirty: true, busy: true });
  e = event();
  listener(e);
  assert.ok(e.prevented);
  // an unconfirmed send: its own warning
  useLeaveGuard({ dirty: false, unconfirmed: { title: 'Leave without confirming?', message: 'm' } });
  e = event();
  listener(e);
  assert.equal(confirms.at(-1).title, 'Leave without confirming?');
  assert.equal(confirms.at(-1).labels.confirm, 'Leave');
  // nothing typed: leave at once
  useLeaveGuard({ dirty: false });
  e = event();
  listener(e);
  assert.equal(e.prevented, false);
  // after a save, the navigation away is not questioned
  const guard = useLeaveGuard({ dirty: true });
  guard.allowLeave();
  e = event();
  listener(e);
  assert.equal(e.prevented, false);
  console.log('H2/H3/H4. leave guard: review → edit, typed input → Discard?, busy → stay, unconfirmed → warning: ok');
}

// ---------------------------------------------------------------- every finding, in the source
{
  const has = (file, pattern, what) => assert.match(read(file), pattern, `${file}: ${what}`);
  const not = (file, pattern, what) => assert.doesNotMatch(read(file), pattern, `${file}: ${what}`);

  // H2 / H3 / H4: review back goes to edit; leaving with input asks
  has('src/features/transfers/CreateTransferScreen.tsx', /showBack onBack=\{unconfirmed \? undefined : backToEdit\}/, 'review ‹ goes back to edit');
  has('src/features/inventory/InventorySetupScreen.tsx', /title="Review Opening Stock" showBack onBack=\{openingCheck \? undefined : backToEdit\}/, 'review ‹ goes back to edit (asks first while a save is unconfirmed)');
  has('src/features/returns/ReceiveReturnScreen.tsx', /showBack onBack=\{unconfirmed \? undefined : backToCounts\}/, 'review ‹ goes back to counts');
  has('app/(cashier)/cashier/local-purchase.tsx', /onHeaderBack=\{\(\) => \{\s*setError\(''\);\s*setReviewing\(false\);/, 'review ‹ goes back to the list');
  has('app/(cashier)/cashier/returns/create.tsx', /onHeaderBack=\{savedRequest \? undefined : \(\) => \{/, 'review ‹ goes back to the list');
  for (const file of [
    'src/features/transfers/CreateTransferScreen.tsx', 'src/features/inventory/InventorySetupScreen.tsx', 'src/features/returns/ReceiveReturnScreen.tsx',
    'app/(cashier)/cashier/local-purchase.tsx', 'app/(cashier)/cashier/returns/create.tsx',
  ]) has(file, /useLeaveGuard\(\{/, 'protects typed input on every way out');
  // M9: the submitted return's header back clears it like Back to home
  // (back to the existing dashboard with dismissTo, never a second dashboard; allowLeave so it is not asked as "discard")
  has('app/(cashier)/cashier/returns/create.tsx', /onHeaderBack=\{\(\) => \{\s*(?:\/\/[^\n]*\n\s*)?allowLeave\(\);\s*useReturnStore\.getState\(\)\.clear\(user\);\s*router\.dismissTo\('\/cashier\/dashboard'\);/, 'done ‹ clears the saved return');
  // M4: sheets ask before losing input
  has('src/features/branches/BranchListScreen.tsx', /onClose=\{requestCloseCreate\}/, 'Create branch');
  has('src/features/employees/EmployeeHub.tsx', /onClose=\{requestCloseCreate\}/, 'Create employee');
  has('src/features/employees/EmployeeHub.tsx', /onClose=\{requestCloseReset\}/, 'Reset PIN');
  has('src/features/pos/BranchStockActions.tsx', /onClose=\{requestClose\}/, 'Add stock / waste');
  has('src/features/sales/ItemVoidForm.tsx', /onClose=\{requestClose\}/, 'Void item');
  has('src/features/inventory/MainInventoryWasteSheet.tsx', /onClose=\{requestClose\}/, 'Main waste');
  for (const form of ['src/features/branches/BranchForm.tsx', 'src/features/employees/CreateEmployeeForm.tsx', 'src/features/employees/ResetPasswordForm.tsx']) {
    has(form, /onDirtyChange\?\.\(formState\.isDirty/, 'reports typed input');
  }
  // L5: Cancel of a changed report asks
  // (the same "Discard changes?" dialog as every other form; header back and Android back ask the same through the leave guard)
  has('app/(cashier)/cashier/incoming.tsx', /confirmAction\(DISCARD_DIALOG\.title, DISCARD_DIALOG\.message, cancelReport, \{/, 'Discard changes?');
  has('app/(cashier)/cashier/incoming.tsx', /useLeaveGuard\(\{ dirty: reportChanged, busy: arrival\.isPending \|\| issue\.isPending \}\);/, 'leaving a changed report asks');
  has('src/features/reports/DiscrepancyDetailScreen.tsx', /useLeaveGuard\(\{ dirty: openForResolve && \(reason !== '' \|\| note\.trim\(\) !== ''\), busy: mutation\.isPending \}\);/, 'leaving a chosen reason or note asks');
  for (const file of ['app/(owner)/owner/profile.tsx', 'app/(manager)/manager/profile.tsx', 'app/(cashier)/cashier/profile.tsx']) {
    has(file, /visible=\{nameSheet\.open\} title="Edit name" scroll onClose=\{nameSheet\.requestClose\}/, 'Edit name: X, outside tap, Android back ask');
    has(file, /visible=\{passwordSheet\.open\} title="Change PIN" scroll onClose=\{passwordSheet\.requestClose\}/, 'Change PIN: X, outside tap, Android back ask');
    has(file, /onCancel=\{passwordSheet\.requestClose\}\s*onGuardChange=\{passwordSheet\.onGuardChange\}/, 'Change PIN: Cancel asks');
    has(file, /showToast\('PIN updated'\)/, 'a toast, like every other routine success');
  }
  // H5: Resolve asks once, after inline checks
  has('src/features/reports/DiscrepancyDetailScreen.tsx', /'Resolve discrepancy\?'[\s\S]{0,200}\{ cancel: 'Cancel', confirm: 'Resolve', tone: 'warning' \}/, 'Resolve confirmation');
  has('src/features/reports/DiscrepancyDetailScreen.tsx', /setFormError\('Select a resolution reason\.'\);/, 'inline check before the dialog');
  // M5: deactivating a branch asks; clear "not saved" wording
  has('src/features/branches/BranchForm.tsx', /'Deactivate branch\?'[\s\S]{0,200}\{ cancel: 'Cancel', confirm: 'Deactivate', tone: 'danger' \}/, 'Deactivate branch?');
  not('src/features/branches/BranchForm.tsx', /close twice/, 'no "close twice" wording');
  // M1 / M2 / M3 / L7: routine success is a toast
  for (const [file, text] of [
    ['src/features/branches/BranchListScreen.tsx', /showToast\(`Branch created · /],
    ['src/features/branches/BranchListScreen.tsx', /showToast\(`Branch deleted · /],
    ['src/features/branches/BranchListScreen.tsx', /showToast\('Branch saved'\)/],
    ['src/features/employees/EmployeeHub.tsx', /showToast\(`Employee created · /],
    ['src/features/employees/EmployeeHub.tsx', /showToast\('Employee saved'\)/],
    ['app/(manager)/manager/products/index.tsx', /showToast\(`Product created · /],
    ['app/(manager)/manager/products/index.tsx', /showToast\(`Product saved · /],
    ['app/(manager)/manager/products/index.tsx', /showToast\(`\$\{product\.name\} archived · /],
    ['app/(manager)/manager/products/archived.tsx', /showToast\(kind === 'restore'/],
    ['src/features/inventory/InventorySetupScreen.tsx', /showToast\('Opening stock saved'\)/],
    ['src/features/transfers/CreateTransferScreen.tsx', /showToast\(`Transfer sent to /],
    ['app/(cashier)/cashier/incoming.tsx', /showToast\(`Stock from \$\{transfer\.from_branch_name\} added to your branch`\)/],
    ['app/(cashier)/cashier/incoming.tsx', /showToast\('Issue reported to Main Branch'\)/],
    ['src/features/sales/ItemVoidForm.tsx', /showToast\(`Voided /],
    ['src/features/inventory/MainInventoryWasteSheet.tsx', /showToast\(`Waste recorded · /],
    ['src/features/reports/DiscrepancyDetailScreen.tsx', /showToast\('Discrepancy resolved'\)/],
    ['src/features/pos/BranchStockActions.tsx', /showToast\(request\.p_action === 'add' \? 'Stock added' : 'Waste recorded'\);/],
    ['src/features/inventory/PendingMainWasteCards.tsx', /showToast\(`Waste recorded · \$\{entry\.productName\}`\)/],
    ['app/(cashier)/cashier/correct-stock.tsx', /showToast\('Stock correction confirmed'\)/],
    ['src/features/notifications/PushNotificationsCard.tsx', /showToast\('Notifications on'\)/],
    ['app/(owner)/owner/profile.tsx', /showToast\('Name updated'\)/],
  ]) has(file, text, 'toast on success');
  // a re-checked unconfirmed change is confirmed like a normal save (a toast), never with its own dialog
  not('src/features/pos/BranchStockActions.tsx', /Stock change confirmed/, 'same feedback for a re-check');
  not('src/features/notifications/PushNotificationsCard.tsx', /alertNotice\('Notifications on'/, 'no modal for a routine success');
  // failures that were tried and did not happen: danger; never warning
  for (const [file, text] of [
    ['src/features/transfers/CreateTransferScreen.tsx', /alertNotice\('Transfer not sent', getInventoryErrorMessage\(error\), 'danger'\)/],
    ['src/features/inventory/PendingMainWasteCards.tsx', /alertNotice\('Waste not recorded', getInventoryErrorMessage\(result\.error\), 'danger'\)/],
    ['src/features/pos/BranchStockActions.tsx', /alertNotice\('Stock change not saved', getErrorMessage\(e\), 'danger'\)/],
    ['app/(cashier)/cashier/correct-stock.tsx', /alertNotice\('Stock correction not saved', getErrorMessage\(e\), 'danger'\)/],
    ['app/(cashier)/cashier/dashboard.tsx', /alertNotice\('Remittance not saved', getShiftErrorMessage\(error\), 'danger'\)/],
  ]) has(file, text, 'a failure is a danger dialog');
  not('src/features/employees/EmployeeHub.tsx', /alertNotice\('Employee created'/, 'no modal for a routine success');
  not('app/(manager)/manager/products/index.tsx', /alertNotice\('Product archived'|setCreateNotice|createNotice/, 'no modal / text line for routine results');
  not('app/(manager)/manager/products/archived.tsx', /setNotice|setActionError/, 'results are a toast / dialog');
  // H10: a partly saved product is a warning dialog with the list
  has('app/(manager)/manager/products/index.tsx', /"Product created, but some settings weren't saved"/, 'partial save warning');
  // H6 / H7 / H8 / H9 / M6 / M10: no raw server text, no native Alert
  not('src/features/sales/ItemVoidForm.tsx', /cause as \{message\?: string\}/, 'no raw void error');
  has('app/(cashier)/cashier/dashboard.tsx', /'code' in error\s*\? getShiftErrorMessage\(error\)/, 'database errors are mapped');
  not('app/(cashier)/cashier/payment.tsx', /raw && raw\.length < 240/, 'no raw price error');
  for (const file of ['src/features/returns/ReceiveReturnScreen.tsx', 'src/features/reports/ShiftRemittanceDetailScreen.tsx']) not(file, /Alert\.alert/, 'app dialog, not native Alert');
  has('src/lib/errors.ts', /SESSION_EXPIRED_MESSAGE = 'Your session expired\. Sign in again to continue\.'/, 'one session message');
  not('src/lib/errors.ts', /then confirm the transfer/, 'no transfer wording elsewhere');
  // M7 / M11
  has('app/(owner)/owner/dashboard.tsx', /alertNotice\("Can't snooze the reminder"/, 'reminder failure is visible');
  has('app/(cashier)/cashier/correct-stock.tsx', /<ManagerScreenHeader title="Last stock correction" showBack \/>/, 'header and back');
  has('app/(cashier)/cashier/correct-stock.tsx', /showToast\('Stock correction confirmed'\)/, 'success toast');
  // L1–L4: labels, casing, wording, tones
  has('src/features/auth/useSignOut.ts', /\{ cancel: 'Cancel', confirm: 'Log out', tone: 'warning' \}/, 'Log out label');
  has('app/(cashier)/cashier/incoming.tsx', /\{ cancel: 'Cancel', confirm: 'Report', tone: 'warning' \}/, 'Report label');
  has('src/features/products/wizardGuards.ts', /cancel: 'Keep editing'/, 'sentence case');
  for (const file of ['app/(cashier)/cashier/dashboard.tsx', 'src/features/notifications/PushNotificationsCard.tsx', 'app/(manager)/manager/products/index.tsx']) {
    not(file, /'Cannot |'Could not |End Shift Complete|Can’t /, 'one wording: "Can\'t …", "Shift ended"');
  }
  has('app/(manager)/manager/products/archived.tsx', /\{ confirm: 'Restore', cancel: 'Cancel', tone: 'info' \}/, 'restoring is not a risk');
  // extended audit: login
  const { getAuthErrorMessage } = loadTs('src/lib/errors.ts');
  assert.equal(getAuthErrorMessage(new Error('Request rate limit reached')), 'Too many sign-in attempts. Wait a minute, then try again.');
  assert.equal(getAuthErrorMessage(new Error('User is banned')), 'This account is inactive. Contact the owner.');
  // extended audit: archive steps far down the page report where they can be seen
  not('src/features/archive/OldSalesDetailsScreen.tsx', /setNotice|setActionError/, 'no line of text at the top of a long page');
  has('src/features/archive/OldSalesDetailsScreen.tsx', /alertNotice\("Can't complete this step", getArchiveErrorMessage\(error\), 'danger'\)/, 'failures are a dialog');
  // the responsive button rows are kept
  for (const file of ['src/components/GlobalAlertModal.tsx', 'src/features/transfers/CreateTransferScreen.tsx', 'src/features/returns/ReceiveReturnScreen.tsx']) has(file, /<ActionButtonRow/, 'button row kept');
  console.log('C1–L7 and the extended screens: pinned in the source: ok');
}

console.log('feedback_system: ALL PASS (unit + source checks; not a device test)');
