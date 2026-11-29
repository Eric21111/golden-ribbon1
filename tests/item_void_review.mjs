// Review void uses the same whole-number check as the preview. Confirmation still calls the void RPC.
import assert from 'node:assert/strict';
import { loadTs } from './_load_ts.mjs';

const bag = [];
const refs = [];
let cursor = 0;
let refCursor = 0;
const confirms = [];
const voids = [];
let profile = { role: 'cashier', id: 'cashier-1' };

const { ItemVoidForm, acceptedVoidQuantity } = loadTs('src/features/sales/ItemVoidForm.tsx', {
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
  },
  'react-native': {
    Pressable: 'Pressable',
    Text: 'Text',
    TextInput: 'Input',
    View: 'View',
    StyleSheet: { create: (styles) => styles },
  },
  '@react-native-vector-icons/ionicons': { default: 'Icon' },
  '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: async () => {} }) },
  '@/components/FilterDropdown': { FilterDropdown: 'Dropdown' },
  '@/components/dashboard/ManagerActionButton': { ManagerActionButton: 'Button' },
  '@/components/dashboard/ManagerBottomSheet': { ManagerBottomSheet: 'Sheet' },
  '@/components/dashboard/theme': { managerColors: { ink: '#111', subtext: '#667', royalBlue: '#1E3A8A', cardSurface: '#fff', cardBorder: '#ddd' } },
  '@/features/auth/AuthProvider': { useAuth: () => ({ profile }) },
  '@/lib/confirmAction': { confirmAction: (...args) => { confirms.push(args); } },
  '@/services/saleService': { voidCashierSaleItem: async (...args) => { voids.push(args); } },
});

const item = { id: 'item-1', quantity: 3, unit_price: 10, subtotal: 30 };
function render() {
  cursor = 0;
  refCursor = 0;
  return ItemVoidForm({ item, name: 'Rice', cashierId: 'cashier-1' });
}
function walk(node, visit) {
  if (!node) return;
  if (Array.isArray(node)) { node.forEach((child) => walk(child, visit)); return; }
  visit(node);
  walk(node.props?.children, visit);
}
function find(type, label) {
  let found;
  walk(render(), (node) => {
    if (node.type === type && (!label || node.props.label === label || node.props.accessibilityLabel === label)) found = node;
  });
  return found;
}
function text() {
  const parts = [];
  walk(render(), (node) => { if (node.type === 'Text' && typeof node.props.children === 'string') parts.push(node.props.children); });
  return parts.join('\n');
}
function review() {
  confirms.length = 0;
  find('Button', 'Review void').props.onPress();
}

assert.equal(acceptedVoidQuantity('2', 3), 2);
assert.equal(acceptedVoidQuantity('0', 3), null);
assert.equal(acceptedVoidQuantity('4', 3), null);
assert.equal(acceptedVoidQuantity('1.5', 3), null);
assert.equal(acceptedVoidQuantity('0.5', 3), null);
assert.equal(acceptedVoidQuantity('', 3), null);
assert.equal(acceptedVoidQuantity(' 2', 3), null);
assert.equal(acceptedVoidQuantity('2d', 3), null);

review();
assert.equal(confirms.length, 0, 'a missing reason does not open confirmation');
assert.match(text(), /Select a reason/);

find('Dropdown').props.onChange('Wrong quantity');
find('Input', 'Quantity to void').props.onChangeText('0');
review();
assert.equal(confirms.length, 0);
assert.match(text(), /Enter a quantity from 1 to 3/);

for (const bad of ['', '1.5', '0.5', '4', '2d', ' 2']) {
  find('Input', 'Quantity to void').props.onChangeText(bad);
  review();
  assert.equal(confirms.length, 0, `${JSON.stringify(bad)} is rejected`);
  assert.equal(voids.length, 0);
}

find('Input', 'Quantity to void').props.onChangeText('2');
review();
assert.equal(confirms.length, 1);
assert.equal(confirms[0][0], 'Void this item?');
assert.match(confirms[0][1], /2 × Rice/);
assert.match(confirms[0][1], /Reason: Wrong quantity/);
assert.equal(confirms[0][3].confirm, 'Confirm void');
assert.equal(voids.length, 0, 'review does not void before confirmation');

const first = confirms[0][2]();
const second = confirms[0][2]();
await Promise.all([first, second]);
assert.equal(voids.length, 1, 'a second confirm while the first is running does not submit twice');
assert.deepEqual(voids[0], [item, 2, 'Wrong quantity', '']);

find('Dropdown').props.onChange('Other');
find('Input', 'Quantity to void').props.onChangeText('1');
review();
assert.equal(confirms.length, 0);
assert.match(text(), /Enter the reason/);
find('Input', 'Other reason').props.onChangeText('  Customer cancelled  ');
review();
assert.equal(confirms.length, 1);
await confirms[0][2]();
assert.equal(voids.at(-1)[3], 'Customer cancelled');

profile = { role: 'manager', id: 'cashier-1' };
assert.equal(render(), null, 'another role cannot void');
profile = { role: 'cashier', id: 'someone-else' };
assert.equal(render(), null, 'another cashier cannot void');

console.log('Item void review passed: shared whole-number check, confirmation, and one submission.');
