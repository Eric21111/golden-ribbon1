// Cashier catalog RPCs are RETURNS TABLE. PostgREST applies order, or, and limit to that
// response, so this mock speaks the query string supabase-js sends. It is not a PostgREST server.
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

import { loadTs } from './_load_ts.mjs';

const { keysetFilter, POSTGREST_PAGE_SIZE } = loadTs('src/lib/postgrestPages.ts');
assert.equal(POSTGREST_PAGE_SIZE, 1000);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const branchA = id(900001);
const order = [
  { column: 'product_name', ascending: true },
  { column: 'product_id', ascending: true },
];

const requests = [];
const db = {
  list_cashier_pos_inventory: [],
  list_cashier_local_purchase_catalog: [],
  list_cashier_day_stock: [],
};
let failPage = null;
let duplicatePage = false;

function resetDb() {
  for (const key of Object.keys(db)) db[key] = [];
  requests.length = 0;
  failPage = null;
  duplicatePage = false;
}

function isAfter(row, columns, values) {
  for (let index = 0; index < columns.length; index += 1) {
    const left = String(row[columns[index].column] ?? '');
    const right = values[index];
    if (left === right) continue;
    const greater = left > right;
    return columns[index].ascending ? greater : !greater;
  }
  return false;
}

function cursorValues(orValue, columns) {
  return columns.map((column) => {
    const operator = column.ascending ? 'gt' : 'lt';
    const match = orValue.match(new RegExp(`${column.column}\\.${operator}\\."((?:[^"]|"")*)"`));
    assert.ok(match, `cursor for ${column.column} in ${orValue}`);
    return match[1].replace(/""/g, '"');
  });
}

function page(url, table) {
  let rows = [...db[table]].sort((left, right) => {
    for (const column of order) {
      const a = String(left[column.column] ?? '');
      const b = String(right[column.column] ?? '');
      if (a === b) continue;
      return a > b ? 1 : -1;
    }
    return 0;
  });
  const cursor = url.searchParams.get('or');
  if (cursor) rows = rows.filter((row) => isAfter(row, order, cursorValues(cursor, order)));
  const limit = Number(url.searchParams.get('limit'));
  assert.equal(limit, 1000);
  assert.equal(url.searchParams.get('offset'), null);
  assert.equal(url.searchParams.get('order'), 'product_name.asc,product_id.asc');
  return rows.slice(0, limit);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const client = createClient('https://example.test', 'test-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input, init) => {
      const url = new URL(input);
      const name = url.pathname.split('/').pop();
      requests.push({ url, method: init?.method, body: init?.body });
      if (requests.length > 80) throw new Error('rpc paging did not stop');
      if (name === 'products') return json([]);
      if (name === 'get_stock_unit_codes') {
        const ids = JSON.parse(init.body).p_product_ids;
        return json(ids.map((product_id) => ({ product_id, stock_unit_code: null })));
      }
      const calls = requests.filter((item) => item.url.pathname.endsWith(`/${name}`)).length;
      if (failPage && failPage.fn === name && failPage.page === calls) {
        return json({ code: '57014', message: 'canceling statement' }, 500);
      }
      let body = page(url, name);
      if (duplicatePage && calls === 2 && body.length) body = [db[name][0], ...body];
      return json(body);
    },
  },
});

const inventoryApi = loadTs('src/services/inventoryService.ts', { '@/lib/supabase': { supabase: client } });

function rpcCalls(fn) {
  return requests.filter((item) => item.url.pathname.endsWith(`/rpc/${fn}`));
}

function posRow(n, extra = {}) {
  return {
    branch_id: branchA,
    branch_name: 'SM1',
    product_id: id(n),
    product_name: `Item ${String(n).padStart(4, '0')}`,
    product_sku: `SKU-${String(n).padStart(4, '0')}`,
    selling_price: 9,
    quantity_on_hand: 1,
    updated_at: '2026-11-01T00:00:00+00:00',
    variants: [],
    inventory_mode: 'piece_stock',
    sellable_quantity: 1,
    stock_uses: null,
    ...extra,
  };
}

function purchaseRow(n, extra = {}) {
  return {
    product_id: id(n),
    product_name: `Item ${String(n).padStart(4, '0')}`,
    product_sku: `SKU-${String(n).padStart(4, '0')}`,
    quantity_on_hand: n,
    ...extra,
  };
}

function dayRow(n, extra = {}) {
  return {
    product_id: id(n),
    product_name: `Item ${String(n).padStart(4, '0')}`,
    on_hand: n + 2,
    awaiting_return: 1,
    available: n + 1,
    stock_unit_code: null,
    ...extra,
  };
}

const readers = [
  ['list_cashier_pos_inventory', () => inventoryApi.listCashierPosInventory(), posRow, (row) => row.product.id],
  ['list_cashier_local_purchase_catalog', () => inventoryApi.listCashierLocalPurchaseCatalog(), purchaseRow, (row) => row.product_id],
  ['list_cashier_day_stock', () => inventoryApi.listCashierDayStock(), dayRow, (row) => row.product_id],
];

for (const [fn, read, make, rowId] of readers) {
  for (const [count, expectedRequests] of [[0, 1], [999, 1], [1000, 2], [1001, 2], [2500, 3]]) {
    resetDb();
    db[fn] = Array.from({ length: count }, (_, n) => make(n));
    const rows = await read();
    assert.equal(rows.length, count, `${fn} ${count}`);
    assert.deepEqual(rows.map(rowId), db[fn].map((row) => row.product_id));
    assert.equal(new Set(rows.map(rowId)).size, count, `${fn} ${count} has no duplicate product`);
    assert.equal(rpcCalls(fn).length, expectedRequests, `${fn} ${count} requests`);
    assert.equal(rpcCalls(fn)[0].method, 'POST');
    assert.equal(rpcCalls(fn)[0].body, '{}');
    assert.equal(rpcCalls(fn)[0].url.searchParams.get('or'), null);
  }
}

// Names stay in the function's name, then id, order. A quoted name and a tie cross the page boundary.
for (const [fn, read, make, rowId] of readers) {
  resetDb();
  const head = Array.from({ length: 999 }, (_, n) => make(n, { product_name: `A${String(n).padStart(4, '0')}` }));
  const quoted = make(999, { product_name: 'Cafe, "No. 1": (main)' });
  const tail = make(1000, { product_name: 'Zed' });
  db[fn] = [tail, quoted, ...head];
  const loaded = await read();
  assert.deepEqual(loaded.map(rowId), [...head, quoted, tail].map((row) => row.product_id), `${fn} order`);
  assert.equal(
    rpcCalls(fn)[1].url.searchParams.get('or'),
    `(${keysetFilter(order, [quoted.product_name, quoted.product_id])})`,
  );

  resetDb();
  const tiedHead = Array.from({ length: 999 }, (_, n) => make(n, { product_name: `A${String(n).padStart(4, '0')}` }));
  const tiedLow = make(1000, { product_name: 'Same' });
  const tiedHigh = make(1001, { product_name: 'Same' });
  db[fn] = [tiedHigh, tiedLow, ...tiedHead];
  const tied = await read();
  assert.deepEqual(tied.map(rowId), [...tiedHead, tiedLow, tiedHigh].map((row) => row.product_id), `${fn} tie`);
}

// A row past the first page keeps its stock, price, and option. A returned null balance stays zero.
{
  resetDb();
  db.list_cashier_pos_inventory = Array.from({ length: 1001 }, (_, n) => posRow(n));
  db.list_cashier_pos_inventory[1000] = posRow(1000, {
    selling_price: '12.50',
    quantity_on_hand: 99,
    sellable_quantity: 7,
    variants: [{ id: id(50), name: 'Regular', selling_price: '4.5', sellable_quantity: 7 }],
    stock_uses: { product: [], variants: {}, drinks: {}, ingredient_stock: {}, ingredient_names: {} },
  });
  db.list_cashier_pos_inventory[1] = posRow(1, { sellable_quantity: null, quantity_on_hand: null });
  const items = await inventoryApi.listCashierPosInventory();
  const last = items.find((item) => item.product.id === id(1000));
  assert.equal(last.quantity_on_hand, 7);
  assert.equal(last.product.selling_price, 12.5);
  assert.equal(last.variants[0].selling_price, 4.5);
  assert.equal(last.variants[0].sellable_quantity, 7);
  assert.equal(items.find((item) => item.product.id === id(1)).quantity_on_hand, 0);
  assert.equal(items.filter((item) => item.product.id === id(1000)).length, 1);
}

{
  resetDb();
  db.list_cashier_local_purchase_catalog = Array.from({ length: 1001 }, (_, n) => purchaseRow(n));
  const rows = await inventoryApi.listCashierLocalPurchaseCatalog();
  assert.equal(rows.find((row) => row.product_id === id(1000)).quantity_on_hand, 1000);
  assert.equal(rows.find((row) => row.product_id === id(0)).quantity_on_hand, 0);
}

{
  resetDb();
  db.list_cashier_day_stock = Array.from({ length: 1001 }, (_, n) => dayRow(n));
  const rows = await inventoryApi.listCashierDayStock();
  assert.equal(rows.find((row) => row.product_id === id(1000)).available, 1001);
  assert.equal(rows.find((row) => row.product_id === id(0)).on_hand, 2);
}

for (const [fn, read] of readers) {
  resetDb();
  db[fn] = Array.from({ length: 1001 }, (_, n) => (fn === 'list_cashier_pos_inventory' ? posRow(n) : fn === 'list_cashier_day_stock' ? dayRow(n) : purchaseRow(n)));
  failPage = { fn, page: 2 };
  await assert.rejects(read(), (error) => error?.code === '57014');
  failPage = null;
  requests.length = 0;
  const rows = await read();
  assert.equal(rows.length, 1001, `${fn} retry`);
  assert.equal(rpcCalls(fn)[0].url.searchParams.get('or'), null, `${fn} retry starts at the first page`);

  resetDb();
  db[fn] = Array.from({ length: 1001 }, (_, n) => (fn === 'list_cashier_pos_inventory' ? posRow(n) : fn === 'list_cashier_day_stock' ? dayRow(n) : purchaseRow(n)));
  duplicatePage = true;
  await assert.rejects(read(), /Catalog page was incomplete/);
  duplicatePage = false;
}

console.log('cashier_rpc_pages: ALL PASS');
