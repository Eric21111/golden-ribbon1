import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

import { loadTs } from './_load_ts.mjs';

const serviceSrc = readFileSync('src/services/saleService.ts', 'utf8');
const logSrc = serviceSrc.slice(
  serviceSrc.indexOf('export async function listBranchSalesLog'),
  serviceSrc.indexOf('export async function reportBranchDailySales'),
);
assert.doesNotMatch(logSrc, /\.range\(/, 'branch sales log must not page with offsets');
assert.match(logSrc, /\.limit\(BRANCH_SALES_LOG_PAGE_SIZE\)/);
assert.match(serviceSrc, /sold_at\.lt\.\$\{soldAt\},and\(sold_at\.eq\.\$\{soldAt\},id\.gt\.\$\{id\}\)/);
assert.match(logSrc, /branchSalesLogCursor\(cursor\.sold_at, cursor\.id\)/);
assert.match(logSrc, /\.order\('sold_at', \{ ascending: false \}\)/);
assert.match(logSrc, /\.order\('id', \{ ascending: true \}\)/);
assert.match(logSrc, /PGRST103/);
assert.match(logSrc, /status', 'completed'/);
assert.match(logSrc, /getTodayRangeManila\(\)/);

const detailSrc = readFileSync('src/features/reports/BranchSalesDetailScreen.tsx', 'utf8');
assert.match(detailSrc, /useClientPagination\(/);
assert.match(detailSrc, /\$\{branchId\}\|\$\{rangeType\}\|\$\{customStart\}\|\$\{customEnd\}/);
assert.match(detailSrc, /orderPagination\.pageItems\.map/);
assert.match(detailSrc, /<Pagination/);
assert.match(detailSrc, /PAGE_SIZE/);
assert.match(detailSrc, /onRetry=\{\(\) => void detail\.refetch\(\)\}/);
assert.match(detailSrc, /Loading sales…/);
assert.match(detailSrc, /Older detailed sales may have been archived/);
assert.match(detailSrc, /branchRow\?\.total_sales/);
assert.match(detailSrc, /branchRow\?\.transaction_count/);

const hubSrc = readFileSync('src/features/reports/BranchHubScreen.tsx', 'utf8');
assert.match(hubSrc, /function PaginatedOrderRows/);
assert.match(hubSrc, /useClientPagination\(sales, resetKey, PAGE_SIZE\)/);
assert.match(hubSrc, /resetKey=\{`\$\{branchId\}\|\$\{rangeType\}\|\$\{customStart\}\|\$\{customEnd\}`\}/);
assert.match(hubSrc, /resetKey=\{`\$\{branchId\}\|\$\{day\}`\}/);
assert.match(hubSrc, /function DayOrdersPanel/);
assert.match(hubSrc, /useBranchSalesLog\(ready \? branchId : '', 'custom', startIso, endIso\)/);
assert.match(hubSrc, /onRetry=\{\(\) => void log\.refetch\(\)\}/);
assert.match(hubSrc, /onRetry=\{\(\) => void ordersQuery\.refetch\(\)\}/);
assert.match(hubSrc, /No completed sales on this day/);
assert.match(hubSrc, /setExpandedDate\(null\)/);
assert.match(hubSrc, /\[branchId, rangeType, customStart, customEnd, daysPagination\.page\]/);

const hooksSrc = readFileSync('src/hooks/useSales.ts', 'utf8');
assert.match(hooksSrc, /queryFn: \(\) => listBranchSalesLog\(branchId, rangeType, startDate, endDate\)/);
assert.match(hooksSrc, /branchSalesLog\(branchId, rangeType, startDate, endDate\)/);
assert.match(hooksSrc, /enabled: Boolean\(branchId\) && isReportRangeReady\(rangeType, startDate, endDate\)/);

const { slicePage, totalPagesFor, PAGE_SIZE } = loadTs('src/lib/pagination.ts');
const { useClientPagination } = loadTs('src/hooks/useClientPagination.ts');
assert.equal(typeof useClientPagination, 'function');
assert.match(readFileSync('src/hooks/useClientPagination.ts', 'utf8'), /setPage\(0\)/);

const branchA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const branchB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const requests = [];
let respond = () => ({ body: [] });

const client = createClient('https://example.test', 'test-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input) => {
      const url = new URL(input);
      requests.push(url);
      if (requests.length > 30) throw new Error('branch sales log pagination did not stop');
      const result = respond(url);
      return new Response(JSON.stringify(result.body), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json', ...(result.headers ?? {}) },
      });
    },
  },
});

const sales = loadTs('src/services/saleService.ts', { '@/lib/supabase': { supabase: client } });

function assertPageRequest(url) {
  assert.equal(url.searchParams.get('limit'), '100');
  assert.equal(url.searchParams.get('offset'), null);
  assert.equal(url.searchParams.get('order'), 'sold_at.desc,id.asc');
  assert.equal(url.searchParams.get('status'), 'eq.completed');
  assert.match(url.searchParams.get('select') ?? '', /cashier:profiles!sales_cashier_id_fkey/);
}

function parseCursor(url) {
  const raw = url.searchParams.get('or');
  if (!raw) return null;
  const match = raw.match(/^\(sold_at\.lt\.(.+),and\(sold_at\.eq\.\1,id\.gt\.(.+)\)\)$/);
  assert.ok(match, `cursor filter: ${raw}`);
  return { sold_at: match[1], id: match[2] };
}

function saleOrder(left, right) {
  if (left.sold_at !== right.sold_at) return left.sold_at < right.sold_at ? 1 : -1;
  if (left.id !== right.id) return left.id < right.id ? -1 : 1;
  return 0;
}

function afterCursor(row, cursor) {
  if (!cursor) return true;
  if (row.sold_at < cursor.sold_at) return true;
  if (row.sold_at > cursor.sold_at) return false;
  return row.id > cursor.id;
}

function rowsFor(url, total, soldAt) {
  assertPageRequest(url);
  const cursor = parseCursor(url);
  return Array.from({ length: total }, (_, index) => ({
    id: `sale-${String(index).padStart(4, '0')}`,
    sale_number: `S-${index}`,
    sold_at: soldAt,
    total_amount: 80,
  }))
    .filter((row) => afterCursor(row, cursor))
    .slice(0, 100);
}

function assertComplete(rows, total) {
  assert.equal(rows.length, total);
  const ids = rows.map((row) => row.id);
  assert.equal(new Set(ids).size, total, 'pages must not duplicate sales');
  const pages = totalPagesFor(rows.length, PAGE_SIZE);
  const visible = [];
  for (let page = 0; page < pages; page += 1) visible.push(...slicePage(rows, page, PAGE_SIZE));
  assert.deepEqual(visible.map((row) => row.id), ids, 'client pages must cover every loaded sale once');
}

const originalNow = Date.now;
Date.now = () => Date.parse('2026-11-29T10:00:00+08:00');

try {
  for (const total of [0, 1, 100, 101, 250]) {
    requests.length = 0;
    respond = (url) => ({ body: rowsFor(url, total, '2026-11-29T02:00:00+08:00') });
    const rows = await sales.listBranchSalesLog(branchA, 'today');
    assertComplete(rows, total);
    const expectedReads = total === 0 || total === 1 ? 1 : total === 100 || total === 101 ? 2 : 3;
    assert.equal(requests.length, expectedReads, `${total} sales`);
    assert.equal(requests[0].searchParams.get('or'), null);
    if (total >= 100) assert.match(requests[1].searchParams.get('or') ?? '', /id\.gt\.sale-0099/);
    if (total === 250) assert.match(requests[2].searchParams.get('or') ?? '', /id\.gt\.sale-0199/);
    for (const url of requests) {
      assert.equal(url.searchParams.get('branch_id'), `eq.${branchA}`);
      assert.deepEqual(url.searchParams.getAll('sold_at'), [
        'gte.2026-11-29T00:00:00+08:00',
        'lt.2026-11-30T00:00:00+08:00',
      ]);
    }
    if (total > 1) {
      assert.equal(rows[0].sold_at, rows[rows.length - 1].sold_at);
      assert.notEqual(rows[0].id, rows[1].id);
    }
  }

  requests.length = 0;
  const dayStart = '2026-11-01T00:00:00+08:00';
  const dayEnd = '2026-11-02T00:00:00+08:00';
  respond = (url) => ({ body: rowsFor(url, 250, '2026-11-01T15:00:00+08:00') });
  const customDay = await sales.listBranchSalesLog(branchA, 'custom', dayStart, dayEnd);
  assertComplete(customDay, 250);
  assert.equal(requests.length, 3);
  for (const url of requests) {
    assert.deepEqual(url.searchParams.getAll('sold_at'), [`gte.${dayStart}`, `lt.${dayEnd}`]);
  }

  requests.length = 0;
  respond = (url) => {
    const branch = url.searchParams.get('branch_id');
    const total = branch === `eq.${branchA}` ? 101 : 1;
    return { body: rowsFor(url, total, '2026-11-29T02:00:00+08:00') };
  };
  assert.equal((await sales.listBranchSalesLog(branchA, 'today')).length, 101);
  const branchReads = requests.length;
  assert.equal((await sales.listBranchSalesLog(branchB, 'today')).length, 1);
  assert.equal(requests.length, branchReads + 1);
  assert.equal(requests.at(-1).searchParams.get('branch_id'), `eq.${branchB}`);

  requests.length = 0;
  respond = (url) => {
    const bounds = url.searchParams.getAll('sold_at').join('|');
    const total = bounds.includes('2026-11-03') ? 1 : 250;
    return { body: rowsFor(url, total, '2026-11-01T15:00:00+08:00') };
  };
  assert.equal(
    (await sales.listBranchSalesLog(branchA, 'custom', '2026-11-01T00:00:00+08:00', '2026-11-02T00:00:00+08:00')).length,
    250,
  );
  assert.equal(
    (await sales.listBranchSalesLog(branchA, 'custom', '2026-11-03T00:00:00+08:00', '2026-11-04T00:00:00+08:00')).length,
    1,
  );

  requests.length = 0;
  respond = (url) => {
    assertPageRequest(url);
    if (parseCursor(url)) {
      return { status: 416, body: { code: 'PGRST103', message: 'Requested range not satisfiable' } };
    }
    return { body: rowsFor(url, 100, '2026-11-29T02:00:00+08:00') };
  };
  assert.equal((await sales.listBranchSalesLog(branchA, 'today')).length, 100);

  respond = () => ({ status: 416, body: { code: 'PGRST103', message: 'Requested range not satisfiable' } });
  await assert.rejects(sales.listBranchSalesLog(branchA, 'today'), (error) => error.code === 'PGRST103');

  let failSecondPage = true;
  const retryCursors = [];
  respond = (url) => {
    assertPageRequest(url);
    retryCursors.push(parseCursor(url)?.id ?? null);
    if (failSecondPage && parseCursor(url)) {
      return { status: 500, body: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    return { body: rowsFor(url, 250, '2026-11-29T02:00:00+08:00') };
  };
  await assert.rejects(sales.listBranchSalesLog(branchA, 'today'));
  failSecondPage = false;
  retryCursors.length = 0;
  const retried = await sales.listBranchSalesLog(branchA, 'today');
  assertComplete(retried, 250);
  assert.deepEqual(retryCursors, [null, 'sale-0099', 'sale-0199']);

  respond = () => ({
    body: [
      { id: 'dup', sale_number: 'S-1', sold_at: '2026-11-29T02:00:00+08:00' },
      { id: 'dup', sale_number: 'S-2', sold_at: '2026-11-29T02:00:00+08:00' },
    ],
  });
  await assert.rejects(sales.listBranchSalesLog(branchA, 'today'), /could not be loaded completely/);

  const tiedAt = '2026-11-29T08:00:00+08:00';
  const newerAt = '2026-11-29T09:00:00+08:00';
  const betweenAt = '2026-11-29T07:30:00+08:00';
  const olderAt = '2026-11-29T07:00:00+08:00';
  const makeSale = (id, soldAt) => ({
    id,
    sale_number: id,
    sold_at: soldAt,
    total_amount: 80,
    status: 'completed',
    branch_id: branchA,
  });
  const boundary = [
    ...Array.from({ length: 98 }, (_, index) => makeSale(`early-${String(index).padStart(3, '0')}`, newerAt)),
    makeSale('tie-a', tiedAt),
    makeSale('tie-b', tiedAt),
    makeSale('tie-c', tiedAt),
    ...Array.from({ length: 20 }, (_, index) => makeSale(`late-${String(index).padStart(3, '0')}`, olderAt)),
  ];

  function queryStore(url, table) {
    assertPageRequest(url);
    assert.equal(url.searchParams.get('branch_id'), `eq.${branchA}`);
    const bounds = url.searchParams.getAll('sold_at');
    const start = bounds.find((item) => item.startsWith('gte.'))?.slice(4);
    const end = bounds.find((item) => item.startsWith('lt.'))?.slice(3);
    const cursor = parseCursor(url);
    return table
      .filter((row) => row.status === 'completed' && row.branch_id === branchA)
      .filter((row) => !start || row.sold_at >= start)
      .filter((row) => !end || row.sold_at < end)
      .filter((row) => afterCursor(row, cursor))
      .sort(saleOrder)
      .slice(0, 100);
  }

  const live = boundary.map((row) => ({ ...row }));
  let reads = 0;
  respond = (url) => {
    reads += 1;
    if (reads === 2) {
      live.find((row) => row.id === 'early-000').status = 'voided';
      live.find((row) => row.id === 'tie-a').status = 'voided';
      live.push(makeSale('inserted-newer', '2026-11-29T11:00:00+08:00'));
      live.push(makeSale('tie-b0', tiedAt));
      live.push(makeSale('inserted-between', betweenAt));
      live.find((row) => row.id === 'late-003').status = 'voided';
    }
    return { body: queryStore(url, live) };
  };
  const shifted = await sales.listBranchSalesLog(branchA, 'today');
  const shiftedIds = shifted.map((row) => row.id);
  assert.equal(new Set(shiftedIds).size, shiftedIds.length);
  assert.ok(shiftedIds.includes('early-000'), 'already read sale stays in the loaded log');
  assert.ok(shiftedIds.includes('tie-a') && shiftedIds.includes('tie-b'));
  assert.equal(shiftedIds.filter((id) => id === 'tie-b').length, 1);
  assert.ok(shiftedIds.includes('tie-c'), 'same-timestamp row after the cursor is kept');
  assert.ok(shiftedIds.includes('tie-b0'), 'same-timestamp insert after the cursor is included once');
  assert.ok(shiftedIds.includes('inserted-between'));
  assert.equal(shiftedIds.includes('inserted-newer'), false, 'insert before the cursor waits for the next refresh');
  assert.equal(shiftedIds.includes('late-003'), false);
  assert.ok(shiftedIds.includes('late-000') && shiftedIds.includes('late-004'));
  assert.equal(reads, 2);
  assert.deepEqual(
    shiftedIds.filter((id) => id.startsWith('tie-')),
    ['tie-a', 'tie-b', 'tie-b0', 'tie-c'],
  );
} finally {
  Date.now = originalNow;
}

console.log(
  'Branch sales log keyset pagination passed: 0/1/100/101/250, tied timestamps, concurrent void and insert, today and custom day, failure and retry.',
);
