// Action buttons: a label is never cut ("…") and never shrunk, at 320 / 360 / 400 dp and with the system font at 1, 1.3, 1.5 and
// 2 (Android's largest). Checks the layout rule (buttonLayout.ts) for every button row in the app, the fixed and the longest
// dynamic standalone labels, the font widths it uses against the Inter Bold file, the no-flicker measuring, and the loading /
// disabled / destructive states of the button itself. Calculations and server renders, not a device test.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { loadTs } from './_load_ts.mjs';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const rnw = require('react-native-web');

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const layout = loadTs('src/components/dashboard/buttonLayout.ts');
const { planButtonRow, buttonMinWidth, buttonLabelWidth, fitButtonLabel, BUTTON_MAX_FONT_SCALE } = layout;

// ---------------------------------------------------------------- 1. the widths come from the real font
{
  const buf = readFileSync('node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf');
  const tables = {};
  for (let i = 0; i < buf.readUInt16BE(4); i++) {
    const o = 12 + i * 16;
    tables[buf.toString('ascii', o, o + 4)] = buf.readUInt32BE(o + 8);
  }
  const unitsPerEm = buf.readUInt16BE(tables.head + 18);
  const metrics = buf.readUInt16BE(tables.hhea + 34);
  const advance = (glyph) => buf.readUInt16BE(tables.hmtx + Math.min(glyph, metrics - 1) * 4);
  let sub = 0;
  for (let i = 0; i < buf.readUInt16BE(tables.cmap + 2); i++) {
    const p = buf.readUInt16BE(tables.cmap + 4 + i * 8);
    const e = buf.readUInt16BE(tables.cmap + 6 + i * 8);
    const off = tables.cmap + buf.readUInt32BE(tables.cmap + 8 + i * 8);
    if (p === 3 && e === 1 && buf.readUInt16BE(off) === 4) sub = off;
  }
  const seg = buf.readUInt16BE(sub + 6) / 2;
  const glyphOf = (code) => {
    for (let s = 0; s < seg; s++) {
      const end = buf.readUInt16BE(sub + 14 + s * 2);
      if (code > end) continue;
      const startAt = sub + 16 + seg * 2;
      const start = buf.readUInt16BE(startAt + s * 2);
      if (code < start) return 0;
      const delta = buf.readInt16BE(startAt + seg * 2 + s * 2);
      const rangeAt = startAt + seg * 4 + s * 2;
      const ro = buf.readUInt16BE(rangeAt);
      if (ro === 0) return (code + delta) & 0xffff;
      const g = buf.readUInt16BE(rangeAt + ro + (code - start) * 2);
      return g === 0 ? 0 : (g + delta) & 0xffff;
    }
    return 0;
  };
  for (const label of ['Cancel', 'Report issue', 'Add · ₱12,345.50', 'Keep editing', 'Local purchase', 'Delete']) {
    let units = 0;
    for (const ch of label) units += advance(glyphOf(ch.codePointAt(0)));
    const fromFont = (units / unitsPerEm) * 15;
    assert.ok(Math.abs(buttonLabelWidth(label) - fromFont) < 0.6, `${label}: table ${buttonLabelWidth(label)} vs font ${fromFont}`);
  }
  // the label follows the system font up to Android's largest size (2x); beyond that (iOS accessibility sizes) it stays at 2x
  assert.equal(BUTTON_MAX_FONT_SCALE, 2);
  assert.equal(buttonLabelWidth('Cancel', 2), 2 * buttonLabelWidth('Cancel', 1));
  assert.equal(buttonLabelWidth('Cancel', 3.1), buttonLabelWidth('Cancel', 2));
  console.log('1. widths match the Inter Bold font file; labels follow the system font up to 2x: ok');
}

// ---------------------------------------------------------------- 2. the rules
{
  const wide = planButtonRow({ width: 400, buttons: [{ label: 'Cancel' }, { label: 'Confirm', icon: true }] });
  assert.equal(wide.mode, 'row');
  assert.equal(wide.dropIcons, false);
  assert.ok(wide.basis[0] < wide.basis[1], 'widths follow the labels, not 50/50');
  const tight = planButtonRow({ width: 280, buttons: [{ label: 'Void logs', icon: true }, { label: 'Local purchase', icon: true }] });
  assert.equal(tight.mode, 'row');
  assert.equal(tight.dropIcons, true, 'icons go first');
  const stacked = planButtonRow({ width: 200, buttons: [{ label: 'Keep editing' }, { label: 'Discard' }] });
  assert.equal(stacked.mode, 'stack', 'stacked only when even without icons they do not fit');
  assert.equal(stacked.fits, true);
  // one button: icon, then no icon, then (only if the label alone is too wide) a second line. Never "…", never smaller text.
  assert.deepEqual(fitButtonLabel('Send stock', 300, { icon: true }), { showIcon: true, singleLine: true });
  assert.deepEqual(fitButtonLabel('Send stock', 120, { icon: true }), { showIcon: false, singleLine: true });
  assert.deepEqual(fitButtonLabel('View Coke Regular (500mL) stock', 200, { icon: true }), { showIcon: false, singleLine: false });
  console.log('2. row, row without icons, stack; one button: icon, no icon, wrap: ok');
}

// ---------------------------------------------------------------- 3. every button row in the app, every phone size and font size
const PHONES = [320, 360, 400];
const FONTS = [1, 1.3, 1.5, 2];
// the width the row gets on a phone of width W (padding of the screen / sheet / modal around it)
const CONTEXTS = {
  modal: (W) => Math.min(W - 32, 400) - 36, // GlobalAlertModal: overlay 16, card 18
  screen: (W) => W - 40, // screen and footer padding 20
  sheet: (W) => W - 32, // bottom sheet padding 16
  pane: () => 280 - 32, // POS order pane on a tablet: at least 280 wide, padding 16
};
const APP = { fontSize: 16, fontFactor: 1.08, padding: 34 }; // AppButton (must match AppButton.tsx, checked in 6)
const icon = (label) => ({ label, icon: true });
const app = (label) => ({ label, metrics: APP });
const ROWS = [
  // GlobalAlertModal: [cancel or secondary, confirm] of every confirm in the app
  ...[
    ['Cancel', 'Continue'], ['Cancel', 'Finalize'], ['Cancel', 'Arrived'], ['Cancel', 'Checkout'], ['Cancel', 'Restore'],
    ['Cancel', 'Delete'], ['Cancel', 'Archive'], ['Keep editing', 'Discard'], ['Cancel', 'Clear all'], ['Add to it', 'Replace it'],
    ['Cancel', 'Replace it'], ['Not now', 'Continue'], ['Cancel', 'Clear'], ['Cancel', 'Remove'], ['Cancel', 'Confirm void'],
    ['Cancel', 'Set to 0'], ['Cancel', 'Fill'], ['Cancel', 'Deactivate'], ['Cancel', 'Activate'], ['Cancel', 'Confirm'], ['OK'],
  ].map((labels) => ['GlobalAlertModal', 'modal', 10, labels.map((label) => ({ label }))]),
  ['cashier dashboard: End Shift PIN / Reopen POS', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Confirm' }]],
  ['cashier incoming: report', 'screen', 10, [{ label: 'Cancel' }, icon('Confirm report')]],
  ['cashier incoming: transfer', 'screen', 10, [{ label: 'Report issue' }, icon('Arrived')]],
  ['cashier inventory footer', 'screen', 10, [icon('Void logs'), icon('Local purchase')]],
  ['cashier payment footer', 'screen', 10, [{ label: 'Back' }, icon('Checkout')]],
  ['cashier payment footer (retry)', 'screen', 10, [{ label: 'Back' }, icon('Retry')]],
  ['cashier payment: Order confirmed', 'modal', 10, [{ label: 'View sale' }, { label: 'Done' }]],
  ['manager inventory footer', 'screen', 10, [icon('Send stock'), { label: 'Opening stock' }]],
  ['manager archived product row', 'screen', 10, [icon('Restore'), icon('Delete')]],
  ['BranchForm', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Save' }]],
  ['BranchForm (create)', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Create' }]],
  ['CreateEmployeeForm', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Create' }]],
  ['ResetPasswordForm', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Reset PIN' }]],
  ['InventorySetupScreen review', 'screen', 10, [{ label: 'Back to edit' }, icon('Confirm')]],
  ['MainStockDetails (opening)', 'sheet', 8, [icon('Opening stock'), icon('Add to waste')]],
  ['MainStockDetails (send)', 'sheet', 8, [icon('Send stock'), icon('Add to waste')]],
  ['BranchStockActions add', 'sheet', 10, [{ label: 'Cancel' }, icon('Add stock')]],
  ['BranchStockActions waste', 'sheet', 10, [{ label: 'Cancel' }, icon('Record waste')]],
  ['PosOrderPane (tablet)', 'pane', 10, [{ label: 'Clear' }, icon('Confirm')]],
  ['PosViewOrderSheet', 'sheet', 10, [{ label: 'Clear' }, icon('Confirm')]],
  ['CreateProductWizard', 'sheet', 10, [{ label: 'Back' }, { label: 'Create product' }]],
  ['Create/EditProductWizard step 2', 'sheet', 10, [{ label: 'Back' }, { label: 'Next: Pricing' }]],
  ['EditProductWizard', 'sheet', 10, [{ label: 'Back' }, { label: 'Save changes' }]],
  ['ReceiveReturnScreen', 'screen', 10, [{ label: 'Back' }, { label: 'Confirm receipt' }]],
  ['ItemVoidForm', 'sheet', 10, [{ label: 'Cancel' }, { label: 'Review void' }]],
  ['SelectedReturnCloseForm', 'screen', 10, [icon('Returns (99)'), icon('Waste (99)')]],
  ['SelectedReturnCloseForm (none picked)', 'screen', 10, [icon('Returns · 99'), icon('Waste (0)')]],
  ['Quantity review (returns / local purchase / drink)', 'screen', 10, [{ label: 'Back to edit' }, icon('Confirm')]],
  ['Quantity review (saved retry)', 'screen', 10, [{ label: 'Back to edit' }, icon('Retry')]],
  ['CreateTransferScreen review', 'screen', 10, [{ label: 'Back to edit' }, icon('Confirm')]],
  // profile forms: AppButton pairs (cashier / manager / owner pass ManagerActionButtons with the same labels)
  ['ChangeNameForm (AppButton)', 'sheet', 8, [app('Cancel'), app('Save')]],
  ['ChangeEmail / ChangePassword step 1 (AppButton)', 'sheet', 8, [app('Cancel'), app('Continue')]],
  ['ChangeEmail / ChangePassword step 2 (AppButton)', 'sheet', 8, [app('Back'), app('Update')]],
  ['ChangeEmail / ChangePassword step 1', 'sheet', 8, [{ label: 'Cancel' }, { label: 'Continue' }]],
];
const summary = { row: 0, rowNoIcons: 0, stack: 0 };
const stackedAt = [];
const wrapsAt = [];
for (const [where, context, gap, buttons] of ROWS) {
  for (const W of PHONES) {
    for (const fontScale of FONTS) {
      const width = CONTEXTS[context](W);
      const plan = planButtonRow({ width, gap, fontScale, buttons });
      if (plan.mode === 'row') {
        const used = plan.basis.reduce((a, b) => a + b, 0) + gap * (buttons.length - 1);
        assert.ok(used <= width, `${where} at ${W}dp x${fontScale}: row wider than its space`);
        summary[plan.dropIcons ? 'rowNoIcons' : 'row']++;
      } else {
        summary.stack++;
        stackedAt.push(`${where} @${W}dp x${fontScale}`);
      }
      // one line for every label up to Android's "Largest" (1.3); beyond it a label may take two lines, never "…"
      if (!plan.fits) {
        assert.ok(fontScale > 1.3, `${where} at ${W}dp x${fontScale}: a label would need two lines`);
        wrapsAt.push(`${where} @${W}dp x${fontScale}`);
      }
      // at the normal font size nothing is stacked on any of the three phones
      if (fontScale === 1) assert.equal(plan.mode, 'row', `${where} at ${W}dp: stacked at the normal font size`);
    }
  }
}
console.log(`3. ${ROWS.length} button rows x ${PHONES.length} phones x ${FONTS.length} font sizes: side by side ${summary.row}, ` +
  `side by side without icons ${summary.rowNoIcons}, stacked ${summary.stack}; two-line labels ${wrapsAt.length}`);
const stackedNames = [...new Set(stackedAt.map((entry) => entry.replace(/ @.*/, '')))];
console.log(`   stacked only with a larger font, in: ${stackedNames.join(', ')}`);
console.log(`   stacked at 360dp/400dp with x1.3: ${stackedAt.filter((e) => /@(360|400)dp x1\.3$/.test(e)).length}`);
if (wrapsAt.length) console.log('   a label on two lines (2x font only):', wrapsAt.join('; '));

// ---------------------------------------------------------------- 4. standalone buttons: fixed labels and the longest dynamic ones
{
  const labels = new Map();
  for (const file of [...walk('app'), ...walk('src')]) {
    const src = read(file);
    for (const m of src.matchAll(/<(ManagerActionButton|AppButton)([\s\S]*?)\/>/g)) {
      const label = m[2].match(/\slabel="([^"]+)"/);
      if (label) labels.set(`${m[1]}:${label[1]}`, { label: label[1], icon: /\sicon=/.test(m[2]), metrics: m[1] === 'AppButton' ? APP : undefined });
    }
  }
  // the longest values the dynamic labels take (the name of a product used as a stock source is the open-ended one)
  for (const [label, hasIcon] of [
    ['Add · ₱123,456.00', false], ['Delete selected (99)', true], ['Apply to 99 products', false], ['Complete End Shift', false],
    ['Returns (99)', true], ['Waste (99)', true], ['Review purchase', false],
    ['View Rice stock', false], ['Back to purchases', false], ['Back to home', false],
  ]) labels.set(`dynamic:${label}`, { label, icon: hasIcon });
  // a product name has no fixed length: a very long one takes two lines (never "…"), see 7
  assert.equal(fitButtonLabel('View Coke Regular (500mL) Family Pack stock', 320 - 40).singleLine, false);
  const twoLines = [];
  for (const { label, icon: hasIcon, metrics } of labels.values()) {
    for (const fontScale of FONTS) {
      const fit = fitButtonLabel(label, 320 - 40, { icon: hasIcon, fontScale, metrics });
      if (fontScale <= 1.3) assert.ok(fit.singleLine, `"${label}" needs two lines at 320dp x${fontScale}`);
      else if (!fit.singleLine) twoLines.push(`"${label}" @x${fontScale}`);
    }
  }
  console.log(`4. ${labels.size} standalone labels (fixed + longest dynamic) on one line at 320dp up to x1.3: ok`);
  if (twoLines.length) console.log('   two lines (never "…") only at:', twoLines.join('; '));
}

// ---------------------------------------------------------------- 5. POS item sheet: Add · ₱… goes under the stepper when it cannot fit beside it
{
  const stepper = 40 * 2 + 48 + 3;
  for (const W of PHONES) {
    for (const fontScale of FONTS) {
      const row = W - 32;
      for (const amount of ['₱85.00', '₱1,234.50', '₱12,345.50', '₱123,456.00']) {
        const label = `Add · ${amount}`;
        const beside = buttonMinWidth(label, { fontScale }) <= row - stepper - 12;
        if (!beside && fontScale <= 1.5) assert.ok(buttonMinWidth(label, { fontScale }) <= row, `${label} fits full width at ${W}dp x${fontScale}`);
      }
    }
  }
  console.log('5. POS Add button: beside the stepper, or full width under it: ok');
}

// ---------------------------------------------------------------- 6. components: no "…", measured before the first paint, accessible
{
  const button = read('src/components/dashboard/ManagerActionButton.tsx');
  const appButton = read('src/components/AppButton.tsx');
  const row = read('src/components/dashboard/ActionButtonRow.tsx');
  const measure = read('src/components/dashboard/useMeasuredWidth.ts');
  for (const [name, src] of [['ManagerActionButton', button], ['AppButton', appButton]]) {
    assert.doesNotMatch(src, /numberOfLines=\{1\}|numberOfLines: 1|adjustsFontSizeToFit|minimumFontScale/, `${name}: no forced one line (= "…") and no shrinking`);
    assert.match(src, /numberOfLines=\{fit\.singleLine \? 1 : undefined\}/, `${name}: one line only when it fits`);
    assert.match(src, /maxFontSizeMultiplier=\{BUTTON_MAX_FONT_SCALE\}/);
    assert.match(src, /useMeasuredWidth\(windowWidth - 40\)/, `${name}: measures itself`);
    assert.match(src, /accessibilityLabel=\{label\}/, `${name}: read out by its label, also while the spinner shows`);
    assert.match(src, /accessibilityState=\{\{ disabled: [^}]+, busy: loading \}\}/);
  }
  assert.match(appButton, /const APP_BUTTON_METRICS: ButtonMetrics = \{ fontSize: 16, fontFactor: 1\.08, padding: spacing\.md \* 2 \+ 2 \};/);
  assert.match(appButton, /AppButton\.layoutMetrics = APP_BUTTON_METRICS;/);
  assert.match(row, /useMeasuredWidth\(estimatedWidth \?\? windowWidth - 40\)/);
  assert.match(row, /layoutMetrics/);
  assert.match(row, /cloneElement\(button, \{ icon: undefined \}\)/, 'icons dropped by the row, not by each screen');
  assert.doesNotMatch(row, /styles\.equal|width == null/, 'no "equal halves until measured" first frame');
  assert.match(measure, /useLayoutEffect\(\(\) => \{\s*const rect = \(ref\.current as unknown as Measurable \| null\)\?\.getBoundingClientRect\?\.\(\);/);
  assert.match(read('src/features/pos/PosItemSheet.tsx'), /const actionRow = useMeasuredWidth\(windowWidth - 32\);/);
  assert.doesNotMatch(read('src/features/pos/PosItemSheet.tsx'), /actionRowWidth > 0/, 'no "not measured yet" first frame');
  const modal = read('src/components/GlobalAlertModal.tsx');
  assert.match(modal, /padding: 16,/);
  assert.match(modal, /paddingHorizontal: 18,/);
  assert.equal((modal.match(/<ActionButtonRow/g) ?? []).length, 2);
  const screens = [
    'app/(cashier)/cashier/dashboard.tsx', 'app/(cashier)/cashier/incoming.tsx', 'app/(cashier)/cashier/inventory.tsx',
    'app/(cashier)/cashier/payment.tsx', 'app/(manager)/manager/inventory/index.tsx', 'app/(manager)/manager/products/archived.tsx',
    'src/features/branches/BranchForm.tsx', 'src/features/employees/CreateEmployeeForm.tsx', 'src/features/employees/ResetPasswordForm.tsx',
    'src/features/inventory/InventorySetupScreen.tsx', 'src/features/inventory/MainStockDetails.tsx', 'src/features/pos/BranchStockActions.tsx',
    'src/features/pos/PosOrderPane.tsx', 'src/features/pos/PosViewOrderSheet.tsx', 'src/features/products/CreateProductWizard.tsx',
    'src/features/products/EditProductWizard.tsx', 'src/features/returns/ReceiveReturnScreen.tsx', 'src/features/sales/ItemVoidForm.tsx',
    'src/features/shifts/SelectedReturnCloseForm.tsx', 'src/features/stock/QuantityReviewScreens.tsx', 'src/features/transfers/CreateTransferScreen.tsx',
    'src/features/profile/ChangeNameForm.tsx', 'src/features/profile/ChangeEmailForm.tsx', 'src/features/profile/ChangePasswordForm.tsx',
  ];
  for (const file of screens) {
    const src = read(file);
    assert.match(src, /<ActionButtonRow/, `${file} uses ActionButtonRow`);
    assert.doesNotMatch(src, /styles\.(buttonHalf|footerButton|closedAction|actionHalf|buttonCol|confirmedButton)\b/, `${file}: no fixed 50/50 halves left`);
    if (file.includes('/profile/')) assert.doesNotMatch(src, /styles\.actions?\b/, `${file}: no fixed 50/50 halves left`);
  }
  // shorter labels where the title already says it
  assert.match(read('app/(manager)/manager/products/archived.tsx'), /\{ confirm: 'Delete', cancel: 'Cancel', tone: 'danger' \}/);
  assert.match(read('src/features/branches/BranchListScreen.tsx'), /\{ confirm: 'Delete', cancel: 'Cancel', tone: 'danger' \}/);
  assert.match(read('src/features/archive/ReadNoticesScreen.tsx'), /\{ confirm: 'Delete', tone: 'danger' \}/);
  assert.match(read('app/(cashier)/cashier/incoming.tsx'), /label="Report issue"/);
  assert.match(read('src/features/pos/BranchStockActions.tsx'), /label=\{action === 'add' \? 'Add stock' : 'Record waste'\}/);
  console.log('6. components: no "…", no shrinking, measured before the first paint, accessible: ok');
}

// ---------------------------------------------------------------- 7. the button's states, rendered (react-native-web)
{
  let dims = { width: 320, height: 640, fontScale: 1, scale: 2 };
  const stubs = {
    'react-native': { ...rnw, useWindowDimensions: () => dims },
    'expo-linear-gradient': { LinearGradient: (p) => React.createElement('div', { 'data-gradient': 'true' }, p.children) },
    '@react-native-vector-icons/ionicons': { __esModule: true, default: (p) => React.createElement('i', { 'data-icon': p.name }) },
  };
  const { ManagerActionButton } = loadTs('src/components/dashboard/ManagerActionButton.tsx', stubs);
  const { AppButton } = loadTs('src/components/AppButton.tsx', stubs);
  const render = (el) => renderToStaticMarkup(el);
  const mab = (props) => render(React.createElement(ManagerActionButton, { label: 'Send stock', onPress() {}, ...props }));

  // normal: icon + label on one line (the server render uses the estimate: a 320dp phone's full-width row)
  let html = mab({ icon: 'paper-plane-outline' });
  assert.match(html, /data-icon="paper-plane-outline"/);
  assert.match(html, /aria-label="Send stock"/);
  assert.match(html, /r-whiteSpace-|r-textOverflow-/, 'one line while it fits (numberOfLines 1)');
  // loading: spinner instead of the label, still named, busy, and not pressable
  html = mab({ icon: 'paper-plane-outline', loading: true });
  assert.doesNotMatch(html, />Send stock</, 'the label is replaced by the spinner');
  assert.match(html, /aria-label="Send stock"/, 'still read out by its label');
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /role="progressbar"/);
  // disabled
  html = mab({ disabled: true });
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, />Send stock</);
  // destructive: solid red; danger: light red; secondary: light blue; primary: navy gradient
  // react-native-web writes styles as atomic classes: look the background class of the button up in its style sheet
  const background = (markup) => {
    const cls = markup.match(/<button[^>]*class="[^"]*\b(r-backgroundColor-\w+)/)?.[1];
    const rule = cls && rnw.StyleSheet.getSheet().textContent.match(new RegExp(`\\.${cls}\\{background-color:([^;}]+)`));
    return rule ? rule[1].replace(/\s/g, '') : '';
  };
  assert.equal(background(mab({ variant: 'destructive', label: 'Delete' })), 'rgba(220,38,38,1.00)');
  assert.equal(background(mab({ variant: 'danger', label: 'Delete' })), 'rgba(254,226,226,1.00)');
  assert.equal(background(mab({ variant: 'secondary', label: 'Cancel' })), 'rgba(234,240,251,1.00)');
  assert.match(mab({ label: 'Confirm' }), /data-gradient="true"/);
  // a label wider than the whole button at the largest font: two lines, never "…", and the icon makes room
  dims = { width: 320, height: 640, fontScale: 2, scale: 2 };
  html = mab({ label: 'View Coke Regular (500mL) stock', icon: 'cube-outline' });
  assert.doesNotMatch(html, /data-icon=/, 'the icon goes first');
  assert.doesNotMatch(html, /r-whiteSpace-|r-textOverflow-|line-clamp/, 'no one-line clamp, so no "…"');
  assert.match(html, />View Coke Regular \(500mL\) stock</, 'the whole label is there');
  // AppButton: same rules
  dims = { width: 320, height: 640, fontScale: 1, scale: 2 };
  html = render(React.createElement(AppButton, { label: 'Continue', loading: true, onPress() {} }));
  assert.match(html, /aria-label="Continue"/);
  assert.match(html, /aria-busy="true"/);
  console.log('7. loading / disabled / destructive / danger / secondary / primary, and the two-line fallback: ok');
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(path));
    else if (path.endsWith('.tsx')) out.push(path);
  }
  return out;
}

console.log('Button layout passed (calculated from the font and server-rendered; not a device test).');
