// Catalog reads must walk past PostgREST max_rows (1000) without offset skips or silent zeros.
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

import { loadTs } from './_load_ts.mjs';

const { keysetFilter, quotePostgrestValue, POSTGREST_PAGE_SIZE } = loadTs('src/lib/postgrestPages.ts');

assert.equal(POSTGREST_PAGE_SIZE, 1000);
assert.equal(quotePostgrestValue('Cafe, "No. 1": (main)'), '"Cafe, ""No. 1"": (main)"');
assert.equal(
  keysetFilter(
    [
      { column: 'name', ascending: true },
      { column: 'id', ascending: true },
    ],
    ['Cafe, "No. 1": (main)', '00000000-0000-4000-8000-000000000999'],
  ),
  'name.gt."Cafe, ""No. 1"": (main)",and(name.eq."Cafe, ""No. 1"": (main)",id.gt."00000000-0000-4000-8000-000000000999")',
);
assert.equal(
  keysetFilter(
    [
      { column: 'archived_at', ascending: false },
      { column: 'id', ascending: true },
    ],
    ['2026-11-01T00:00:00+00:00', 'id-1'],
  ),
  'archived_at.lt."2026-11-01T00:00:00+00:00",and(archived_at.eq."2026-11-01T00:00:00+00:00",id.gt."id-1")',
);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const branchA = id(900001);
const branchB = id(900002);

const requests = [];
const db = {
  products: [],
  branch_inventory: [],
  branch_products: [],
  product_variants: [],
  product_stock_uses: [],
  product_drink_choices: [],
  branch_product_variants: [],
};
let failPage = null;
let duplicatePage = false;
let rangeNotSatisfiable = false;

function resetDb() {
  for (const key of Object.keys(db)) db[key] = [];
  requests.length = 0;
  failPage = null;
  duplicatePage = false;
  rangeNotSatisfiable = false;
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

function matches(url, row) {
  if (url.searchParams.get('archived_at') === 'is.null' && row.archived_at != null) return false;
  if (url.searchParams.get('archived_at') === 'not.is.null' && row.archived_at == null) return false;
  if (url.searchParams.get('is_active') === 'eq.true' && row.is_active !== true) return false;
  const branch = url.searchParams.get('branch_id');
  if (branch?.startsWith('eq.') && row.branch_id !== branch.slice(3)) return false;
  for (const orValue of url.searchParams.getAll('or')) {
    if (orValue.includes('.gt.') || orValue.includes('.lt.')) continue;
    const term = orValue.match(/ilike\.%([^%]+)%/);
    if (term) {
      const needle = term[1].toLowerCase();
      const haystack = `${row.name ?? ''} ${row.sku ?? ''}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
  }
  return true;
}

function page(url, table) {
  const order = (url.searchParams.get('order') ?? 'id.asc').split(',').map((part) => {
    const [column, direction] = part.split('.');
    return { column, ascending: direction !== 'desc' };
  });
  let rows = db[table].filter((row) => matches(url, row));
  rows.sort((left, right) => {
    for (const column of order) {
      const a = String(left[column.column] ?? '');
      const b = String(right[column.column] ?? '');
      if (a === b) continue;
      const greater = a > b;
      return column.ascending ? (greater ? 1 : -1) : greater ? -1 : 1;
    }
    return 0;
  });
  const cursor = url.searchParams.getAll('or').find((value) => value.includes('.gt.') || value.includes('.lt.'));
  if (cursor) rows = rows.filter((row) => isAfter(row, order, cursorValues(cursor, order)));
  const limit = Number(url.searchParams.get('limit'));
  assert.equal(limit, 1000);
  assert.equal(url.searchParams.get('offset'), null);
  return rows.slice(0, limit);
}

const client = createClient('https://example.test', 'test-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input) => {
      const url = new URL(input);
      requests.push(url);
      if (requests.length > 40) throw new Error('catalog paging did not stop');
      const table = url.pathname.split('/').pop();
      const tableRequests = requests.filter((item) => item.pathname.endsWith(`/${table}`)).length;
      if (failPage && failPage.table === table && failPage.page === tableRequests) {
        return new Response(JSON.stringify({ code: '57014', message: 'canceling statement' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (rangeNotSatisfiable && tableRequests === 2) {
        return new Response(JSON.stringify({ code: 'PGRST103', message: 'Requested range not satisfiable' }), {
          status: 416,
          headers: { 'content-type': 'application/json' },
        });
      }
      let body = page(url, table);
      if (duplicatePage && tableRequests === 2 && body.length) {
        const first = page(new URL(url.origin + url.pathname + '?limit=1000&order=id.asc'), table)[0];
        body = [first, ...body];
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  },
});

const productsApi = loadTs('src/services/productService.ts', { '@/lib/supabase': { supabase: client } });
const inventoryApi = loadTs('src/services/inventoryService.ts', { '@/lib/supabase': { supabase: client } });
const branchProductsApi = loadTs('src/services/branchProductService.ts', { '@/lib/supabase': { supabase: client } });

function product(n, extra = {}) {
  return {
    id: id(n),
    name: `Item ${String(n).padStart(4, '0')}`,
    sku: `SKU-${String(n).padStart(4, '0')}`,
    archived_at: null,
    is_active: true,
    sell_in_pos: true,
    selling_price: 9,
    ...extra,
  };
}

function countTable(table) {
  return requests.filter((url) => url.pathname.endsWith(`/${table}`)).length;
}

async function expectProductPages(count, requestsExpected) {
  resetDb();
  db.products = Array.from({ length: count }, (_, n) => product(n));
  const rows = await productsApi.listProducts();
  assert.equal(rows.length, count, `${count} products`);
  assert.deepEqual(rows.map((row) => row.id), db.products.map((row) => row.id));
  assert.equal(countTable('products'), requestsExpected, `${count} products uses ${requestsExpected} requests`);
  assert.equal(new Set(rows.map((row) => row.id)).size, count);
}

await expectProductPages(0, 1);
await expectProductPages(1, 1);
await expectProductPages(999, 1);
await expectProductPages(1000, 2);
await expectProductPages(1001, 2);
await expectProductPages(2500, 3);

// A full page's cursor is the last row, and the follow-up is empty rather than another copy.
{
  resetDb();
  db.products = Array.from({ length: 1000 }, (_, n) => product(n));
  await productsApi.listProducts();
  const second = requests[1];
  assert.equal(second.searchParams.get('order'), 'name.asc,id.asc');
  const last = db.products[999];
  assert.equal(
    second.searchParams.get('or'),
    `(${keysetFilter(
      [
        { column: 'name', ascending: true },
        { column: 'id', ascending: true },
      ],
      [last.name, last.id],
    )})`,
  );
}

// A name that has to be quoted is the keyset cursor into the next page.
{
  resetDb();
  const head = Array.from({ length: 999 }, (_, n) => product(n, { name: `A${String(n).padStart(4, '0')}` }));
  const quoted = product(999, { name: 'Cafe, "No. 1": (main)' });
  const tail = product(1000, { name: 'Zed' });
  db.products = [tail, quoted, ...head];
  const loaded = await productsApi.listProducts();
  assert.deepEqual(loaded.map((row) => row.id), [...head, quoted, tail].map((row) => row.id));
  assert.match(requests[1].searchParams.get('or'), /Cafe, ""No\. 1"": \(main\)/);
}

// The same name uses the id tie-break, so the second row is not dropped or repeated.
{
  resetDb();
  const head = Array.from({ length: 999 }, (_, n) => product(n, { name: `A${String(n).padStart(4, '0')}` }));
  const tiedLow = product(1000, { name: 'Same' });
  const tiedHigh = product(1001, { name: 'Same' });
  db.products = [tiedHigh, tiedLow, ...head];
  const loaded = await productsApi.listProducts();
  assert.deepEqual(loaded.map((row) => row.id), [...head, tiedLow, tiedHigh].map((row) => row.id));
  assert.match(requests[1].searchParams.get('or'), new RegExp(`id\\.gt\\."${tiedLow.id}"`));
}

// Active filter, archived rows, and a search stay on every page.
{
  resetDb();
  db.products = [
    product(1, { is_active: false }),
    product(2, { archived_at: '2026-11-02T00:00:00+00:00', name: 'Archived' }),
    product(3, { name: 'Mango Cake' }),
    product(4, { name: 'Tea' }),
  ];
  const active = await productsApi.listProducts({ activeOnly: true });
  assert.deepEqual(active.map((row) => row.name), ['Mango Cake', 'Tea']);
  assert.equal(requests.at(-1).searchParams.get('is_active'), 'eq.true');
  assert.equal(requests.at(-1).searchParams.get('archived_at'), 'is.null');

  requests.length = 0;
  const archived = await productsApi.listArchivedProducts();
  assert.deepEqual(archived.map((row) => row.name), ['Archived']);
  assert.equal(requests[0].searchParams.get('order'), 'archived_at.desc,id.asc');

  requests.length = 0;
  const found = await productsApi.listProducts({ search: 'Mango' });
  assert.deepEqual(found.map((row) => row.id), [id(3)]);
  assert.match(requests[0].searchParams.get('or'), /name\.ilike\.%Mango%/);
}

// A row removed before its page is absent. A row inserted behind the cursor is not
// pulled forward, and a row inserted past the cursor is included. Nothing is repeated.
{
  const pages = [];
  const backing = Array.from({ length: 1001 }, (_, n) => product(n));
  let calls = 0;
  const pagingClient = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input);
        calls += 1;
        if (calls === 2) {
          assert.equal(pages[0][pages[0].length - 1].id, id(999));
          backing.splice(backing.findIndex((row) => row.id === id(1000)), 1);
          backing.push(product(8000, { name: 'Item 0500' }));
          backing.push(product(1500));
        }
        const order = [
          { column: 'name', ascending: true },
          { column: 'id', ascending: true },
        ];
        let rows = [...backing].sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1));
        const cursor = url.searchParams.get('or');
        if (cursor) rows = rows.filter((row) => isAfter(row, order, cursorValues(cursor, order)));
        const body = rows.slice(0, 1000);
        pages.push(body);
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  });
  const api = loadTs('src/services/productService.ts', { '@/lib/supabase': { supabase: pagingClient } });
  const rows = await api.listProducts();
  const early = product(20);
  assert.equal(calls, 2);
  assert.equal(rows.filter((row) => row.id === early.id).length, 1);
  assert.equal(rows.some((row) => row.id === id(1500)), true);
  assert.equal(rows.some((row) => row.id === id(8000)), false);
  assert.equal(rows.some((row) => row.id === id(1000)), false);
  assert.equal(rows.filter((row) => row.id === id(999)).length, 1);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
}

// A failed later page rejects the whole read. Retry starts over and returns every row.
{
  resetDb();
  db.products = Array.from({ length: 1001 }, (_, n) => product(n));
  failPage = { table: 'products', page: 2 };
  await assert.rejects(productsApi.listProducts(), (error) => error?.code === '57014');
  failPage = null;
  requests.length = 0;
  const rows = await productsApi.listProducts();
  assert.equal(rows.length, 1001);
  assert.equal(requests[0].searchParams.get('or'), null, 'retry does not reuse the failed cursor');
}

{
  resetDb();
  db.products = Array.from({ length: 1001 }, (_, n) => product(n));
  duplicatePage = true;
  await assert.rejects(productsApi.listProducts(), /Catalog page was incomplete/);
  duplicatePage = false;
}

{
  resetDb();
  db.products = Array.from({ length: 1000 }, (_, n) => product(n));
  rangeNotSatisfiable = true;
  const rows = await productsApi.listProducts();
  rangeNotSatisfiable = false;
  assert.equal(rows.length, 1000);
}

// Balances and branch assignments page on their own, then merge. A real missing balance is zero.
{
  resetDb();
  db.products = Array.from({ length: 1001 }, (_, n) => product(n));
  db.branch_inventory = [
    { id: id(1), branch_id: branchA, product_id: id(0), quantity_on_hand: 4 },
    { id: id(2), branch_id: branchA, product_id: id(1000), quantity_on_hand: 7 },
    { id: id(3), branch_id: branchB, product_id: id(1000), quantity_on_hand: 99 },
  ];
  db.branch_products = Array.from({ length: 1001 }, (_, n) => ({
    branch_id: branchA,
    product_id: id(n),
    selling_price: n === 1000 ? 12.5 : 3,
    is_active: true,
  }));
  const branch = { id: branchA, name: 'SM1', is_main_branch: false };
  requests.length = 0;
  const items = await inventoryApi.listInventory(branch, false);
  assert.equal(items.length, 1001);
  assert.equal(items.find((item) => item.product.id === id(0)).quantity_on_hand, 4);
  assert.equal(items.find((item) => item.product.id === id(1)).quantity_on_hand, 0);
  assert.equal(items.find((item) => item.product.id === id(1000)).quantity_on_hand, 7);
  assert.equal(items.find((item) => item.product.id === id(1000)).product.selling_price, 12.5);
  assert.equal(items.some((item) => item.quantity_on_hand === 99), false);
  assert.equal(countTable('products'), 2);
  assert.equal(countTable('branch_inventory'), 1);
  assert.equal(countTable('branch_products'), 2);
  assert.ok(requests.filter((url) => url.pathname.endsWith('/branch_inventory')).every((url) => url.searchParams.get('branch_id') === `eq.${branchA}`));

  const main = { id: branchA, name: 'Main', is_main_branch: true };
  requests.length = 0;
  db.products.push(product(3, { is_active: false, name: 'Inactive' }));
  const mainItems = await inventoryApi.listInventory(main, true);
  assert.equal(mainItems.some((item) => item.product.name === 'Inactive'), false);
  assert.equal(countTable('branch_products'), 0);
  assert.equal(requests.some((url) => url.searchParams.get('is_active') === 'eq.true'), true);
}

// A balance page that fails does not become zero stock for the missing rows.
{
  resetDb();
  db.products = [product(1)];
  db.branch_inventory = Array.from({ length: 1001 }, (_, n) => ({
    id: id(n + 10),
    branch_id: branchA,
    product_id: id(n),
    quantity_on_hand: 5,
  }));
  failPage = { table: 'branch_inventory', page: 2 };
  await assert.rejects(inventoryApi.listInventory({ id: branchA, name: 'Main', is_main_branch: true }, false), (error) => error?.code === '57014');
  failPage = null;
}

// SKUs include archived products. Variant ids past 1000 still mark their product as having options.
{
  resetDb();
  db.products = Array.from({ length: 1001 }, (_, n) => product(n, n === 1000 ? { archived_at: '2026-11-03T00:00:00+00:00' } : {}));
  const skus = await productsApi.listProductSkus();
  assert.equal(skus.length, 1001);
  assert.equal(skus.filter((sku) => sku === 'SKU-1000').length, 1);

  resetDb();
  db.product_variants = Array.from({ length: 1001 }, (_, n) => ({
    id: id(n),
    product_id: id(Math.floor(n / 2)),
    name: `Opt ${n}`,
    sort_order: n,
  }));
  const optionIds = await productsApi.listProductIdsWithOptions();
  assert.equal(optionIds.length, 501);
  assert.ok(optionIds.includes(id(500)));

  resetDb();
  db.product_variants = Array.from({ length: 1001 }, (_, n) => ({
    id: id(n),
    product_id: id(n),
    name: 'Only',
    sort_order: 0,
  }));
  const setup = await productsApi.listStockSetupData();
  assert.equal(setup.variants.length, 1001);
  assert.equal(setup.stockUses.length, 0);
  assert.equal(setup.drinkChoices.length, 0);
}

// Category icons: a failed later page returns no partial map. A full read keeps every id.
{
  resetDb();
  db.products = Array.from({ length: 1001 }, (_, n) => product(n, { product_category: n === 1000 ? 'drinks' : 'snacks' }));
  failPage = { table: 'products', page: 2 };
  const failed = await inventoryApi.listCashierProductCategories();
  assert.equal(failed.size, 0);
  failPage = null;
  const categories = await inventoryApi.listCashierProductCategories();
  assert.equal(categories.size, 1001);
  assert.equal(categories.get(id(1000)), 'drinks');
}

{
  resetDb();
  db.branch_products = Array.from({ length: 1001 }, (_, n) => ({
    branch_id: branchA,
    product_id: id(n),
    selling_price: n + 1,
    is_active: n !== 5,
  }));
  const rows = await branchProductsApi.listBranchProducts(branchA);
  assert.equal(rows.length, 1001);
  assert.equal(rows[1000].selling_price, 1001);
  assert.equal(rows[1000].product_id, id(1000));
  const active = await branchProductsApi.listBranchProducts(branchA, true);
  assert.equal(active.some((row) => row.product_id === id(5)), false);

  db.branch_product_variants = Array.from({ length: 1001 }, (_, n) => ({
    id: id(n),
    branch_id: branchA,
    product_id: id(n),
    name: n < 999 ? `A${String(n).padStart(4, '0')}` : n === 999 ? 'Size, "L": (large)' : 'Zed',
    selling_price: 2,
    is_active: true,
  }));
  requests.length = 0;
  const variants = await branchProductsApi.listBranchVariantsForBranch(branchA);
  assert.equal(variants.length, 1001);
  assert.equal(variants.find((row) => row.id === id(999)).name, 'Size, "L": (large)');
  assert.equal(variants.at(-1).selling_price, 2);
  assert.match(requests[1].searchParams.get('or'), /Size, ""L"": \(large\)/);
}

console.log('catalog_page_reads: ALL PASS');
