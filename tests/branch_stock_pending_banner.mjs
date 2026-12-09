// The "last stock change not confirmed" state of Branch inventory: one slim amber line that says what is unconfirmed, with a plain
// "Check" text button; and a check that can never spin forever. Source assertions only; a device tap is not run here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const src = read('src/features/pos/BranchStockActions.tsx');
const inventory = read('app/(cashier)/cashier/inventory.tsx');
const service = read('src/services/stockCorrectionService.ts');

// the old context-free big button is gone, in the list and in the sheet
assert.doesNotMatch(src, /<ManagerActionButton label="Check last stock change"/);
// one strip, used in both places, says which change is unconfirmed
assert.equal((src.match(/<PendingChangeCard /g) ?? []).length, 2, 'list strip and the sheet use the same component');
assert.match(src, /request\.p_action === 'add' \? 'Add' : 'Waste'/);
// the same card as every other unconfirmed stock change (Send Stock, Main waste): UnconfirmedChangeCard, built like the stock rows
// below it: white card, 40px icon chip (only the chip is amber), app fonts (Inter) everywhere
const card = read('src/components/dashboard/UnconfirmedChangeCard.tsx');
assert.match(src, /<UnconfirmedChangeCard\s+title="Unconfirmed change"/);
assert.match(card, /card: \{[\s\S]*?backgroundColor: '#FFFFFF',[\s\S]*?borderColor: managerColors\.cardBorder,[\s\S]*?borderRadius: 16/);
assert.match(card, /icon: \{ width: 40, height: 40, borderRadius: 12,[^}]*backgroundColor: '#FEF3C7' \}/);
const cardStyles = card.slice(card.indexOf('const styles = StyleSheet.create('));
const cardTextStyles = cardStyles.split('\n').filter((l) => /color: /.test(l) && /^\s*(title|detail|error|buttonLabel|discardLabel):/.test(l));
assert.equal(cardTextStyles.length, 5);
for (const line of cardTextStyles) {
  assert.match(line, /fontFamily: 'Inter_/, `every pending text style sets the app font: ${line.trim()}`);
}
assert.doesNotMatch(src, /pendingStrip|Check now|not confirmed<|\{detail\} not confirmed|pendingCard:/, 'the amber strip and the separate card are gone');
assert.match(card, /\{error \? 'Retry' : 'Check'\}/, 'a light-blue Check button; Retry after a failed check');
assert.match(src, /accessibilityLabel="Check last stock change"/, 'the spoken name of the button is unchanged');
assert.match(card, /accessibilityLabel=\{accessibilityLabel \?\? /);
// a failed check is explained INSIDE the card; the loose red line under it is not shown while a change is pending
assert.match(card, /\{error && !busy \? \(\s*<Text accessibilityRole="alert" style=\{styles\.error\}>/);
assert.match(src, /\{!row && !!error && !pending && \(/);
assert.match(src, /\{!!error && !pending && \(/);
assert.equal((src.match(/<PendingChangeCard [^>]*error=\{error\}/g) ?? []).length, 2, 'both places pass the error into the card');
// the product's name comes from the list the screen already has
assert.match(inventory, /productNameFor=\{\(productId\) => data\?\.find\(\(stockRow\) => stockRow\.product_id === productId\)\?\.product_name\}/);

// the check sends exactly what was saved (same key, so it cannot be applied twice); only the way the result is shown changed
assert.match(src, /const request =\s*pending \?\?/);
assert.match(src, /localStorage\.setItem\(storageKey, JSON\.stringify\(request\)\)/);
// a normal save and a re-checked change are confirmed the same way as Send Stock and Main waste: a toast
assert.match(src, /showToast\(request\.p_action === 'add' \? 'Stock added' : 'Waste recorded'\);/);
assert.doesNotMatch(src, /Stock change confirmed/);
assert.match(src, /alertNotice\('Stock change not saved', getErrorMessage\(e\), 'danger'\);/, 'a definite refusal is a dialog (failed: danger)');
// only a database / PostgREST code is a definite answer; everything else keeps the saved request
assert.match(src, /if \(!isUncertainWriteError\(e\)\) \{\s*localStorage\.removeItem\(storageKey\);/);
assert.match(src, /: BRANCH_STOCK_ACTION_UNCONFIRMED_MESSAGE\);/, 'no answer is never shown as a failure');
assert.doesNotMatch(src, /setNotice\(/, 'no small line of text for results any more');

// never stuck on loading: no answer in 15 seconds ends the wait, keeps the same request, and says so
assert.match(service, /BRANCH_STOCK_ACTION_TIMEOUT_MS = 15000/);
assert.match(service, /\.rpc\('record_branch_stock_action', request\)\.abortSignal\(controller\.signal\)/);
assert.match(service, /clearTimeout\(timer\)/);
assert.match(src, /name === 'RequestTimeout' \? BRANCH_STOCK_ACTION_TIMEOUT_MESSAGE/);
assert.match(src, /\} finally \{\s*sending\.current = false;\s*setBusy\(false\);/, 'busy always ends');
// a timeout is not a terminal answer: the saved request is NOT discarded
const terminal = src.slice(src.indexOf('if (!isUncertainWriteError(e)) {'), src.indexOf('} else setError('));
assert.ok(terminal.length > 0);
assert.doesNotMatch(terminal, /RequestTimeout/);

// the "74 products" count line above the list is gone
assert.doesNotMatch(inventory, /resultsCount|'product' : 'products'/);

console.log('Branch stock pending-change strip passed.');
