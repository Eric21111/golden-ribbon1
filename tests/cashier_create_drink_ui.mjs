// Cashier Create Drink Product: validation, review, one confirmation, and a stable retry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadTs } from './_load_ts.mjs';

const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, value),
  removeItem: (key) => memory.delete(key),
};

const bag = [];
const refs = [];
let cursor = 0;
let refCursor = 0;
const calls = [];
const invalidated = [];
let gate = null;
const session = { profile: { id: 'cashier-1', branch_id: 'sm-1', branch: { name: 'SM 1' } } };
const finished = [];
const cancelled = [];

const { CreateDrinkPurchase } = loadTs('src/features/stock/CreateDrinkPurchase.tsx', {
  react: {
    useState(initial) {
      const index = cursor++;
      if (!(index in bag)) bag[index] = initial;
      return [bag[index], (next) => {
        bag[index] = typeof next === 'function' ? next(bag[index]) : next;
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useMemo: (fn) => fn(),
  },
  'react-native': {
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Text: 'Text',
    TextInput: 'Input',
    View: 'View',
    StyleSheet: { create: (styles) => styles },
  },
  '@react-native-vector-icons/ionicons': { default: 'Icon' },
  '@tanstack/react-query': {
    useQueryClient: () => ({
      invalidateQueries: async ({ queryKey }) => invalidated.push(queryKey),
    }),
  },
  '@/components/FormField': {
    FormField: (props) => ({ type: 'Field', props }),
  },
  '@/components/Screen': { Screen: ({ children }) => children },
  '@/components/dashboard/ManagerActionButton': {
    ManagerActionButton: (props) => ({ type: 'Button', props }),
  },
  // the button row only arranges its buttons (see tests/button_layout.mjs); here its children are what matters
  '@/components/dashboard/ActionButtonRow': { ActionButtonRow: ({ children }) => children },
  '@/components/dashboard/ManagerScreenHeader': {
    ManagerScreenHeader: (props) => ({ type: 'Header', props }),
  },
  '@/components/dashboard/theme': {
    managerColors: { ink: '#111', subtext: '#667', royalBlue: '#1E3A8A', cardBorder: '#ddd', cardSurface: '#fff' },
    statChipColors: { blue: { chip: '#DCE8FC', icon: '#1E3A8A' } },
  },
  '@/features/auth/AuthProvider': {
    useAuth: () => ({ profile: session.profile }),
  },
  'expo-sqlite/localStorage/install': {},
  '@/features/products/CategoryIcon': { CategoryIcon: () => null },
  '@/components/StockUnitHint': { StockUnitHint: () => null },
  '@/services/inventoryService': {
    createCashierDrinkPurchase: (input) => {
      calls.push(input);
      return new Promise((resolve, reject) => {
        gate = { resolve, reject };
      });
    },
  },
});

const { cashierDrinkDraftError } = loadTs('src/features/stock/cashierDrinkPurchase.ts');
const { isValidPieceOpsQuantity } = loadTs('src/lib/halfStepQuantity.ts');
const { formatLiveStock } = loadTs('src/lib/format.ts');
const { getCashierDrinkErrorMessage, isUncertainCashierDrinkError } = loadTs('src/lib/errors.ts');

function reset() {
  bag.length = 0;
  refs.length = 0;
  calls.length = 0;
  invalidated.length = 0;
  finished.length = 0;
  cancelled.length = 0;
  gate = null;
  memory.clear();
  session.profile = { id: 'cashier-1', branch_id: 'sm-1', branch: { name: 'SM 1' } };
}

function forgetScreen() {
  bag.length = 0;
  refs.length = 0;
}

function expand(node) {
  if (node == null || typeof node === 'string' || typeof node === 'number') return node;
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node.type === 'function') return expand(node.type(node.props));
  const children = node.props?.children;
  return children === undefined ? node : { ...node, props: { ...node.props, children: expand(children) } };
}

function tree() {
  cursor = 0;
  refCursor = 0;
  return expand(CreateDrinkPurchase({
    onClose: () => cancelled.push(true),
    onFinished: () => finished.push(true),
  }));
}

function walk(node, visit) {
  if (node == null || typeof node === 'string' || typeof node === 'number') return;
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  visit(node);
  walk(node.props?.children, visit);
}

function buttons() {
  const found = [];
  walk(tree(), (node) => {
    if (node.type === 'Button') found.push(node.props);
  });
  return found;
}

function button(label) {
  return buttons().find((props) => props.label === label);
}

function fields() {
  const found = [];
  walk(tree(), (node) => {
    if (node.type === 'Field') found.push(node.props);
  });
  return found;
}

function inputs() {
  const found = [];
  walk(tree(), (node) => {
    if (node.type === 'Input') found.push(node.props);
  });
  return found;
}

function field(label) {
  return fields().find((props) => props.label === label)
    ?? inputs().find((props) => props.accessibilityLabel === label);
}

function text() {
  const parts = [];
  walk(tree(), (node) => {
    if (node.type === 'Text') {
      const value = node.props.children;
      if (typeof value === 'string') parts.push(value);
    }
    // an inline message under a FormField is part of what the cashier sees
    if (node.type === 'Field' && typeof node.props.error === 'string') parts.push(node.props.error);
  });
  return parts.join('\n');
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

assert.equal(cashierDrinkDraftError({ name: 'A', sellingPrice: '10', quantity: '1' }), 'Use 2 to 120 characters.');
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '0', quantity: '1' }), 'Enter a price above 0.');
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '1.234', quantity: '1' }), 'Enter a price above 0.');
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '10', quantity: '0' }), 'Enter a valid quantity.');
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '10', quantity: '0.3' }), 'Enter a valid quantity.');
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '10', quantity: '0.5' }), null);
assert.equal(cashierDrinkDraftError({ name: 'Iced Tea', sellingPrice: '35.50', quantity: '4' }), null);
assert.equal(isValidPieceOpsQuantity(0.5, { fractionalOps: false }), false);
assert.match(getCashierDrinkErrorMessage({ message: 'A product with this name already exists.' }), /not added to your branch/);
assert.match(getCashierDrinkErrorMessage({ message: 'Complete pending remittance before recording local purchases.' }), /pending remittance/i);
assert.equal(isUncertainCashierDrinkError({ code: '55000', message: 'Branch inventory is frozen until pending reconciliation completes.' }), false);
assert.match(
  getCashierDrinkErrorMessage({ message: 'Branch inventory is frozen until pending reconciliation completes.' }),
  /pending remittance/i,
);
assert.equal(isUncertainCashierDrinkError({ code: '55000', message: 'Branch inventory is frozen after final close for this business day.' }), false);
assert.match(
  getCashierDrinkErrorMessage({ message: 'Branch inventory is frozen after final close for this business day.' }),
  /next business day/i,
);
assert.equal(isUncertainCashierDrinkError({ code: '22023', message: 'This drink was created for another branch. It was not added to your current branch.' }), false);
assert.match(getCashierDrinkErrorMessage({ message: 'Unauthorized: cashier access is required.' }), /not authorized/i);
assert.equal(isUncertainCashierDrinkError(new TypeError('Failed to fetch')), true);
assert.match(getCashierDrinkErrorMessage(new TypeError('Failed to fetch')), /uncertain/i);
assert.equal(formatLiveStock(0.5), '0 pcs');
assert.equal(formatLiveStock(10.5), '10 pcs');
assert.equal(formatLiveStock(24), '24 pcs');

reset();
assert.match(text(), /Drink details/);
assert.match(text(), /Stock for SM 1/, 'the section names the branch');
assert.doesNotMatch(text(), /Unsold stock stays at|instead of returning to Main/, 'the blue note under the quantity is gone');
assert.doesNotMatch(text(), /Category/, 'the form no longer repeats the fixed category');
assert.equal(field('Product name').required, true);
assert.doesNotMatch(text(), /2 to 120|price above 0|valid quantity/, 'no message before Review is tried');
field('Product name').onChangeText('A');
button('Review drink').onPress();
assert.match(text(), /2 to 120/);
assert.equal(field('Product name').error != null, true, 'the name message sits under the name field');
assert.match(text(), /price above 0/, 'the price message shows with it, not one at a time');
assert.match(text(), /valid quantity/, 'the quantity message shows with it');
assert.equal(button('Confirm'), undefined);
field('Product name').onChangeText('Iced Tea');
assert.equal(field('Product name').error, undefined, 'a fixed field clears its own message');
assert.match(text(), /price above 0/, 'the other messages stay until they are fixed');
field('Product name').onChangeText('A');
field('Product name').onChangeText('Iced Tea');
field('Selling price').onChangeText('1.234');
assert.equal(field('Selling price').value, '');
field('Selling price').onChangeText('35.50');
field('Purchased quantity').onChangeText('0.3');
assert.equal(field('Purchased quantity').value, '');
field('Purchased quantity').onChangeText('0.5');
button('Review drink').onPress();
assert.match(text(), /Drink Details/);
assert.match(text(), /Iced Tea/);
assert.match(text(), /Drinks/);
assert.match(text(), /Enabled/);
assert.match(text(), /Keep Unsold Stock at Branch/);
assert.match(text(), /SM 1/);
assert.match(text(), /Selling price/);
assert.match(text(), /Selling price\n₱35\n/);
assert.match(text(), /purchasing/);
assert.equal(calls.length, 0);
button('Back to edit').onPress();
assert.equal(button('Review drink') != null, true);
assert.equal(calls.length, 0, 'cancelling the review does not create the drink');

button('Review drink').onPress();
button('Confirm').onPress();
button('Confirm').onPress();
assert.equal(calls.length, 1, 'a second confirmation while the first is in flight does not submit again');
const first = calls[0];
assert.equal(first.name, 'Iced Tea');
assert.equal(first.sellingPrice, '35.50');
assert.equal(first.quantity, '0.5');
assert.equal(first.idempotencyKey.length >= 16, true);
gate.reject(new TypeError('Failed to fetch'));
await flush();
assert.match(text(), /uncertain/i);
const saved = JSON.parse(memory.values().next().value);
assert.equal(saved.key, first.idempotencyKey);
assert.equal(saved.name, 'Iced Tea');
assert.equal(saved.done, false);
forgetScreen();
assert.match(text(), /uncertain/i, 'leaving the screen keeps the same request');
assert.equal(button('Retry') != null, true);
button('Retry').onPress();
assert.equal(calls.length, 2);
assert.deepEqual(calls[1], first, 'the retry keeps the key and the payload');
gate.resolve('product-1');
await flush();
assert.match(text(), /purchased stock were added/);
assert.deepEqual(invalidated, [
  ['local-purchase-catalog'],
  ['inventory'],
  ['cashier-day-stock'],
  ['products'],
  ['cashier-product-categories'],
  ['inventory', 'cashier-pos', 'sm-1'],
]);
button('Back to purchases').onPress();
assert.equal(finished.length, 1);
assert.equal(calls.length, 2, 'returning to Local Purchase does not record the stock again');

reset();
field('Product name').onChangeText('Iced Tea');
field('Selling price').onChangeText('10');
field('Purchased quantity').onChangeText('1');
button('Review drink').onPress();
button('Confirm').onPress();
gate.reject({ code: '23505', message: 'A product with this name already exists.' });
await flush();
assert.match(text(), /not added to your branch/);
button('Back to edit').onPress();
field('Product name').onChangeText('Lemon Tea');
button('Review drink').onPress();
button('Confirm').onPress();
assert.equal(calls[1].name, 'Lemon Tea');
assert.equal(calls[1].idempotencyKey, calls[0].idempotencyKey);
gate.reject({ code: '55000', message: 'Complete pending remittance before recording local purchases.' });
await flush();
assert.match(text(), /pending remittance/i);
gate = null;
button('Confirm').onPress();
gate.reject({ code: '42501', message: 'Unauthorized: cashier access is required.' });
await flush();
assert.match(text(), /not authorized/i);

reset();
field('Product name').onChangeText('Iced Tea');
field('Selling price').onChangeText('10');
field('Purchased quantity').onChangeText('2');
button('Review drink').onPress();
button('Confirm').onPress();
gate.reject({ code: '55000', message: 'Branch inventory is frozen after final close for this business day.' });
await flush();
assert.match(text(), /next business day/);
assert.equal(memory.size, 0, 'a definite freeze clears the saved request');
assert.equal(button('Retry'), undefined);
button('Back to edit').onPress();
assert.equal(field('Product name').editable, true);
let header;
walk(tree(), (node) => {
  if (node.type === 'Header') header = node.props;
});
header.onBack();
assert.equal(cancelled.length, 1, 'the cashier can leave the rejected request');
forgetScreen();
assert.equal(button('Retry'), undefined, 'the rejected request does not return after leaving');

reset();
field('Product name').onChangeText('Iced Tea');
field('Selling price').onChangeText('10');
field('Purchased quantity').onChangeText('2');
button('Review drink').onPress();
button('Confirm').onPress();
gate.reject(new TypeError('Failed to fetch'));
await flush();
const pendingKey = calls[0].idempotencyKey;
assert.deepEqual([...memory.keys()], ['golden-ribbon-cashier-drink-v1:cashier-1:sm-1']);
forgetScreen();
session.profile = { id: 'cashier-2', branch_id: 'sm-1', branch: { name: 'SM 1' } };
assert.equal(button('Retry'), undefined, 'another cashier does not see the pending request');
assert.equal(field('Product name').value, '');
forgetScreen();
session.profile = { id: 'cashier-1', branch_id: 'sm-2', branch: { name: 'SM 2' } };
assert.equal(button('Retry'), undefined, 'the same cashier at another branch does not replay it');
assert.match(text(), /SM 2/);
forgetScreen();
session.profile = { id: 'cashier-1', branch_id: 'sm-1', branch: { name: 'SM 1' } };
assert.equal(button('Retry') != null, true);
button('Retry').onPress();
assert.equal(calls.at(-1).idempotencyKey, pendingKey, 'only the same cashier and branch retries the saved request');

const screen = readFileSync('app/(cashier)/cashier/local-purchase.tsx', 'utf8');
const form = readFileSync('src/features/stock/CreateDrinkPurchase.tsx', 'utf8');
assert.match(screen, /Create Drink Product/);
assert.match(screen, /Only drinks enabled at this branch/);
assert.equal(screen.split('await recordBranchLocalPurchase(').length - 1, 1, 'the purchase is recorded in one place only');
assert.equal(form.includes('recordBranchLocalPurchase'), false);
assert.match(form, /createCashierDrinkPurchase/);
assert.equal(screen.includes("router.dismissTo('/cashier/dashboard')"), true, 'Done returns to the existing dashboard');
assert.equal(screen.includes("router.replace('/cashier/dashboard')"), false, 'never a second dashboard on top of it');

console.log('cashier create drink ui: ok');
