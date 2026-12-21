// Report totals must stay unknown until the query that owns them succeeds.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { loadTs } from './_load_ts.mjs';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const rnw = require('react-native-web');

const { confirmedQueryData } = loadTs('src/features/reports/confirmedQueryData.ts');

assert.equal(
  confirmedQueryData({ data: undefined, isLoading: true, isError: false }),
  undefined,
  'initial load is not an empty result',
);
assert.deepEqual(
  confirmedQueryData({ data: [], isLoading: false, isError: false, error: null }),
  [],
  'a successful empty result stays empty',
);
assert.deepEqual(
  confirmedQueryData({ data: [{ id: 'a' }], isLoading: false, isError: false, error: null }),
  [{ id: 'a' }],
);
assert.equal(
  confirmedQueryData({ data: undefined, isLoading: false, isError: true, error: new Error('down') }),
  undefined,
  'failure without cache is not zero',
);
assert.equal(
  confirmedQueryData({ data: [{ id: 'cached' }], isLoading: false, isError: true, error: new Error('down') }),
  undefined,
  'failure with cache is not treated as the current result',
);
assert.deepEqual(
  confirmedQueryData({ data: [{ id: 'kept' }], isLoading: false, isError: false, error: null }),
  [{ id: 'kept' }],
  'background refetch still exposes the last success',
);

const flat = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const Pass = (props) => React.createElement('div', null, props.children);
let params = {};
let refetchCalls = [];
let lastRetry = null;
const refetch = () => {
  refetchCalls.push('refetch');
};

function query(overrides = {}) {
  return {
    data: undefined,
    error: null,
    isLoading: false,
    isError: false,
    isFetched: false,
    isFetching: false,
    isRefetching: false,
    refetch,
    ...overrides,
  };
}

const branch = {
  branch_id: 'b1',
  branch_name: 'SM1',
  transaction_count: 7,
  total_sales: 100,
  quantity_sold: 16,
  transfer_missing_qty: 1,
  transfer_excess_qty: 2,
  return_missing_qty: 0,
  return_excess_qty: 0,
  total_missing_qty: 1,
  total_excess_qty: 2,
};

const details = {
  branch: { id: 'b1', name: 'SM1' },
  metrics: {
    transaction_count: 4,
    total_sales: 80,
    quantity_sold: 9,
    transfer_missing_qty: 0,
    transfer_excess_qty: 0,
    return_missing_qty: 0,
    return_excess_qty: 0,
    total_missing_qty: 0,
    total_excess_qty: 0,
  },
};

let listState = query({ isLoading: true });
let detailState = query({ isLoading: true });

const ui = {
  'react-native': rnw,
  'expo-router': {
    router: { push() {} },
    useFocusEffect() {},
    useLocalSearchParams: () => params,
  },
  'expo-linear-gradient': { LinearGradient: Pass },
  '@react-native-vector-icons/ionicons': { __esModule: true, default: () => null },
  '@/components/ConstrainedWidth': { ConstrainedWidth: Pass },
  '@/components/Screen': { Screen: Pass },
  '@/components/Pagination': { Pagination: () => null },
  '@/components/FilterDropdown': { FilterDropdown: () => null },
  '@/components/dashboard/CurrencyText': {
    CurrencyText: (p) => React.createElement('span', null, p.value),
  },
  '@/components/dashboard/ListRowCard': {
    ListRowCard: (p) => React.createElement('div', null, `ROW:${p.title}:${p.subtitle ?? ''}`),
  },
  '@/components/dashboard/ManagerBadge': { ManagerBadge: () => null },
  '@/components/dashboard/ManagerBottomSheet': { ManagerBottomSheet: () => null },
  '@/components/dashboard/ManagerFeedback': {
    EmptyState: (p) => React.createElement('div', null, `EMPTY:${p.title}`),
    ErrorState: (p) => {
      lastRetry = p.onRetry;
      return React.createElement('div', null, `ERROR:${p.message}`);
    },
    LoadingState: (p) => React.createElement('div', null, `LOADING:${p.label}`),
  },
  '@/components/dashboard/ManagerScreenHeader': {
    ManagerScreenHeader: (p) => React.createElement('div', null, `HEADER:${p.title}`),
  },
  '@/components/dashboard/SearchInput': { SearchInput: () => null },
  '@/components/dashboard/StatTile': {
    StatTile: (p) => React.createElement('div', null, `${p.label}:${p.value}`),
  },
  '@/components/dashboard/ToolbarIconButtons': {
    FilterIconButton: () => null,
    SortIconButton: () => null,
  },
  '@/components/dashboard/theme': {
    managerColors: {
      ink: '#111',
      subtext: '#667',
      royalBlue: '#13c',
      cardBorder: '#ddd',
      cardSurface: '#fff',
    },
    statChipColors: { blue: { chip: '#def', icon: '#13c' }, gold: { chip: '#fed', icon: '#a80' }, red: { chip: '#fdd', icon: '#a00' }, green: { chip: '#dfd', icon: '#0a0' } },
  },
  '@/features/reports/DateRangeFilter': {
    DateRangeFilter: () => null,
    resolveReportRange: (rangeType, customStart, customEnd) => {
      if (rangeType === 'today') return { rpcRangeType: 'today' };
      if (rangeType === 'all_time') return { rpcRangeType: 'all_time' };
      return { rpcRangeType: 'custom', startIso: customStart || undefined, endIso: customEnd || undefined };
    },
  },
  '@/features/reports/ReportSectionHeading': {
    ReportSectionHeading: (p) => React.createElement('div', null, p.title),
  },
  '@/features/reports/branchHub': {
    firstSearchParam: (value) => (Array.isArray(value) ? value[0] ?? '' : value ?? ''),
    parseReportDateFilter: (value) =>
      ['all_time', 'today', 'this_week', 'this_month', 'custom'].includes(value) ? value : 'today',
    branchHubHref: () => '/hub',
    branchInventoryReconciliationHref: () => '/recon',
    salesOverviewHref: () => '/sales',
    transferReturnIssuesHref: () => '/issues',
  },
  '@/features/reports/productSalesDashboard': {
    productSalesOverviewHref: () => '/products',
    productSalesBranchHref: () => '/products',
  },
  '@/hooks/useReconciliation': {
    useBranchPerformance: () => listState,
    useBranchPerformanceDetails: () => detailState,
    useTransferDiscrepanciesReport: () => transferState,
    useReturnDiscrepanciesReport: () => returnState,
  },
  '@/lib/nameAccent': { accentForName: () => 'blue' },
};

const { BranchPerformanceReportScreen, BranchPerformanceDetailScreen } = loadTs(
  'src/features/reports/BranchPerformanceScreens.tsx',
  ui,
);

const renderOps = () => flat(renderToStaticMarkup(React.createElement(BranchPerformanceReportScreen)));
const renderDetail = () => flat(renderToStaticMarkup(React.createElement(BranchPerformanceDetailScreen)));

params = {};
listState = query({ isLoading: true, isFetching: true });
{
  const text = renderOps();
  assert.match(text, /LOADING:Calculating branch operations…/);
  assert.match(text, /Total items sold:—/);
  assert.match(text, /Completed sales:—/);
  assert.match(text, /Discrepancy units:—/);
  assert.doesNotMatch(text, /Total items sold:0/);
  assert.doesNotMatch(text, /EMPTY:/);
  assert.doesNotMatch(text, /SM1/);
}

listState = query({
  data: undefined,
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
});
{
  const text = renderOps();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Total items sold:—/);
  assert.doesNotMatch(text, /Total items sold:0/);
  assert.doesNotMatch(text, /EMPTY:No selling branches/);
  assert.doesNotMatch(text, /ERROR:.*EMPTY:|EMPTY:.*ERROR:/);
}

listState = query({
  data: [branch],
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
});
{
  const text = renderOps();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Completed sales:—/);
  assert.doesNotMatch(text, /SM1/);
  assert.doesNotMatch(text, /EMPTY:No selling branches/);
  assert.doesNotMatch(text, /Completed sales:7/);
}

refetchCalls = [];
renderToStaticMarkup(React.createElement(BranchPerformanceReportScreen));
assert.equal(typeof lastRetry, 'function');
lastRetry();
assert.deepEqual(refetchCalls, ['refetch']);

listState = query({ data: [], isLoading: false, isFetched: true });
{
  const text = renderOps();
  assert.match(text, /Total items sold:0/);
  assert.match(text, /Completed sales:0/);
  assert.match(text, /Discrepancy units:0/);
  assert.match(text, /EMPTY:No selling branches/);
  assert.doesNotMatch(text, /ERROR:/);
  assert.doesNotMatch(text, /LOADING:/);
}

listState = query({ data: [branch], isLoading: false, isFetched: true, isRefetching: true, isFetching: true });
{
  const text = renderOps();
  assert.match(text, /Total items sold:16/);
  assert.match(text, /Completed sales:7/);
  assert.match(text, /Discrepancy units:3/);
  assert.match(text, /SM1/);
  assert.doesNotMatch(text, /LOADING:/);
  assert.doesNotMatch(text, /EMPTY:/);
  assert.doesNotMatch(text, /Total items sold:—/);
}

params = { range: 'custom' };
listState = query({ isLoading: false, isFetched: false, data: undefined });
{
  const text = renderOps();
  assert.match(text, /EMPTY:Select a date range/);
  assert.match(text, /Total items sold:—/);
  assert.doesNotMatch(text, /EMPTY:No selling branches/);
  assert.doesNotMatch(text, /Total items sold:0/);
}

params = { id: 'b1' };
detailState = query({ isLoading: true, isFetching: true });
{
  const text = renderDetail();
  assert.match(text, /LOADING:Loading branch details…/);
  assert.match(text, /Items sold:—/);
  assert.doesNotMatch(text, /Items sold:0/);
  assert.doesNotMatch(text, /ROW:Branch Hub/);
  assert.doesNotMatch(text, /No discrepancies/);
}

detailState = query({
  data: details,
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
});
{
  const text = renderDetail();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Items sold:—/);
  assert.doesNotMatch(text, /Items sold:9/);
  assert.doesNotMatch(text, /ROW:Branch Hub/);
  assert.doesNotMatch(text, /No discrepancies/);
}

detailState = query({ data: details, isLoading: false, isFetched: true, isRefetching: true, isFetching: true });
{
  const text = renderDetail();
  assert.match(text, /Items sold:9/);
  assert.match(text, /Completed sales:4/);
  assert.match(text, /Discrepancy units:0/);
  assert.match(text, /ROW:Branch Hub/);
  assert.match(text, /No discrepancies/);
  assert.doesNotMatch(text, /LOADING:/);
}

const transferRecord = {
  id: 't1',
  transfer_number: 'TR-1',
  product_name: 'Cake',
  product_sku: 'CK',
  branch_name: 'SM1',
  branch_id: 'b1',
  discrepancy_type: 'missing',
  difference: 3,
  status: 'open',
  created_at: '2026-11-29T01:00:00+08:00',
  quantity_sent: 5,
  quantity_received: 2,
  stock_unit_code: 'piece',
};
const returnRecord = {
  id: 'r1',
  return_number: 'RET-1',
  product_name: 'Juice',
  product_sku: 'JC',
  branch_name: 'SM1',
  branch_id: 'b1',
  discrepancy_type: 'excess',
  difference: -4,
  status: 'resolved',
  created_at: '2026-11-29T02:00:00+08:00',
  quantity_returned: 4,
  quantity_received: 8,
  stock_unit_code: 'piece',
};

let transferState = query({ isLoading: true, isFetching: true });
let returnState = query({ isLoading: true, isFetching: true });
let branchState = query({ data: [{ id: 'b1', name: 'SM1', is_active: true, is_main_branch: false }], isLoading: false, isFetched: true });
let cutoverState = query({ data: null, isLoading: false, isFetched: true, isSuccess: true });

const { TransferDiscrepanciesReportScreen, ReturnDiscrepanciesReportScreen } = loadTs(
  'src/features/reports/DiscrepancyReportsScreens.tsx',
  {
    ...ui,
    '@tanstack/react-query': { useQuery: () => cutoverState },
    '@/hooks/useBranches': { useBranches: () => branchState },
    '@/services/stockUnitCutoverService': { getEggHalfUnitCutoverAt: async () => null },
  },
);

params = {};
const renderTransfers = () =>
  flat(
    renderToStaticMarkup(
      React.createElement(TransferDiscrepanciesReportScreen, { detailHref: (id) => `/t/${id}` }),
    ),
  );

transferState = query({ isLoading: true, isFetching: true });
{
  const text = renderTransfers();
  assert.match(text, /LOADING:Loading transfer discrepancies…/);
  assert.match(text, /Discrepancy records:—/);
  assert.match(text, /Total missing items:—/);
  assert.match(text, /Total excess items:—/);
  assert.doesNotMatch(text, /Discrepancy records:0/);
  assert.doesNotMatch(text, /EMPTY:No transfer discrepancies/);
  assert.doesNotMatch(text, /ROW:TR-1/);
}

transferState = query({
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
});
{
  const text = renderTransfers();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Discrepancy records:—/);
  assert.doesNotMatch(text, /EMPTY:No transfer discrepancies/);
  assert.doesNotMatch(text, /Discrepancy records:0/);
}

transferState = query({
  data: [transferRecord],
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
});
{
  const text = renderTransfers();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Total missing items:—/);
  assert.doesNotMatch(text, /ROW:TR-1/);
  assert.doesNotMatch(text, /EMPTY:No transfer discrepancies/);
  assert.doesNotMatch(text, /Total missing items:3/);
}

refetchCalls = [];
renderToStaticMarkup(React.createElement(TransferDiscrepanciesReportScreen, { detailHref: (id) => `/t/${id}` }));
assert.equal(typeof lastRetry, 'function');
lastRetry();
assert.deepEqual(refetchCalls, ['refetch']);

transferState = query({ data: [], isLoading: false, isFetched: true });
{
  const text = renderTransfers();
  assert.match(text, /Discrepancy records:0/);
  assert.match(text, /Total missing items:0/);
  assert.match(text, /Total excess items:0/);
  assert.doesNotMatch(text, /Total missing items:0 pcs/);
  assert.doesNotMatch(text, /Total excess items:0 pcs/);
  assert.match(text, /EMPTY:No transfer discrepancies/);
  assert.doesNotMatch(text, /ERROR:/);
}

transferState = query({
  data: [transferRecord],
  isLoading: false,
  isFetched: true,
  isFetching: true,
  isRefetching: true,
});
cutoverState = query({ isLoading: false, isFetched: true, isError: true, error: new Error('cutover down') });
branchState = query({ isLoading: false, isFetched: true, isError: true, error: new Error('branches down') });
{
  const text = renderTransfers();
  assert.match(text, /Discrepancy records:1/);
  assert.match(text, /Total missing items:3 pcs/);
  assert.match(text, /Total excess items:0/);
  assert.doesNotMatch(text, /Total excess items:0 pcs/);
  assert.match(text, /ROW:TR-1/);
  assert.doesNotMatch(text, /LOADING:/);
  assert.doesNotMatch(text, /ERROR:/);
  assert.doesNotMatch(text, /EMPTY:/);
}

params = { range: 'custom' };
transferState = query({ isLoading: false, isFetched: false });
{
  const text = renderTransfers();
  assert.match(text, /EMPTY:Select a date range/);
  assert.match(text, /Discrepancy records:—/);
  assert.doesNotMatch(text, /EMPTY:No transfer discrepancies/);
}

params = {};
const renderReturns = () =>
  flat(
    renderToStaticMarkup(
      React.createElement(ReturnDiscrepanciesReportScreen, { detailHref: (id) => `/r/${id}` }),
    ),
  );
returnState = query({ data: [returnRecord], isLoading: false, isFetched: true });
cutoverState = query({ data: null, isSuccess: true, isLoading: false, isFetched: true });
{
  const text = renderReturns();
  assert.match(text, /Discrepancy records:1/);
  assert.match(text, /Total excess items:4 pcs/);
  assert.match(text, /ROW:RET-1/);
  assert.doesNotMatch(text, /EMPTY:No return discrepancies/);
}
returnState = query({ data: [], isLoading: false, isFetched: true });
{
  const text = renderReturns();
  assert.match(text, /Discrepancy records:0/);
  assert.match(text, /EMPTY:No return discrepancies/);
  assert.doesNotMatch(text, /ERROR:/);
}
returnState = query({ isLoading: true, isFetching: true });
{
  const text = renderReturns();
  assert.match(text, /LOADING:Loading return discrepancies…/);
  assert.match(text, /Discrepancy records:—/);
  assert.doesNotMatch(text, /EMPTY:No return discrepancies/);
  assert.doesNotMatch(text, /Discrepancy records:0/);
}

const Issues = loadTs('app/(owner)/owner/reports/discrepancies/index.tsx', {
  ...ui,
  '@/components/dashboard/StatTilePair': {
    StatTilePair: (p) => React.createElement('div', null, `${p.left.label}:${p.left.value}|${p.right.label}:${p.right.value}`),
  },
  '@/features/products/ProductFilterControls': {
    ListFilterSummary: (p) => React.createElement('div', null, `COUNT:${p.countText}`),
    ListFiltersSheet: () => null,
  },
  '@/features/products/listFilters': {
    DEFAULT_LIST_FILTERS: {},
  },
  '@/hooks/useBranches': { useBranches: () => branchState },
  '@tanstack/react-query': { useQuery: () => cutoverState },
  '@/services/stockUnitCutoverService': { getEggHalfUnitCutoverAt: async () => null },
}).default;

const renderIssues = () => flat(renderToStaticMarkup(React.createElement(Issues)));

params = {};
branchState = query({
  data: [{ id: 'b1', name: 'SM1', is_active: true, is_main_branch: false }],
  isLoading: false,
  isFetched: true,
});
transferState = query({ isLoading: true, isFetching: true });
returnState = query({ isLoading: true, isFetching: true });
{
  const text = renderIssues();
  assert.match(text, /HEADER:Delivery Inconsistencies/);
  assert.match(text, /LOADING:Loading delivery inconsistencies…/);
  assert.match(text, /Total inconsistency units:—/);
  assert.match(text, /Transfer units:—/);
  assert.match(text, /Return units:—/);
  assert.doesNotMatch(text, /Transfer units:0/);
  assert.doesNotMatch(text, /EMPTY:/);
  assert.doesNotMatch(text, /ROW:/);
}

transferState = query({ data: [transferRecord], isLoading: false, isFetched: true });
returnState = query({ isLoading: true, isFetching: true });
{
  const text = renderIssues();
  assert.match(text, /Transfer units:3 pcs/);
  assert.match(text, /Return units:—/);
  assert.match(text, /Total inconsistency units:—/);
  assert.match(text, /LOADING:Loading delivery inconsistencies…/);
  assert.doesNotMatch(text, /EMPTY:No branches/);
  assert.doesNotMatch(text, /ROW:SM1/);
}

returnState = query({
  isLoading: false,
  isFetched: true,
  isError: true,
  error: new Error('Network request failed'),
  data: [returnRecord],
});
{
  const text = renderIssues();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /Transfer units:3 pcs/);
  assert.match(text, /Return units:—/);
  assert.match(text, /Total inconsistency units:—/);
  assert.doesNotMatch(text, /EMPTY:/);
  assert.doesNotMatch(text, /ROW:SM1/);
}

params = { branchId: 'b1' };
{
  const text = renderIssues();
  assert.match(text, /ERROR:Unable to connect/);
  assert.match(text, /ROW:TR-1/);
  assert.match(text, /Transfer units:3 pcs/);
  assert.match(text, /Return units:—/);
  assert.doesNotMatch(text, /ROW:RET-1/);
  assert.doesNotMatch(text, /EMPTY:No delivery inconsistencies/);
  assert.doesNotMatch(text, /Open:0/);
}

transferState = query({ data: [], isLoading: false, isFetched: true });
returnState = query({ data: [], isLoading: false, isFetched: true });
{
  const text = renderIssues();
  assert.match(text, /Total inconsistency units:0/);
  assert.match(text, /Transfer units:0/);
  assert.match(text, /Return units:0/);
  assert.doesNotMatch(text, /Total inconsistency units:0 pcs/);
  assert.doesNotMatch(text, /Transfer units:0 pcs/);
  assert.doesNotMatch(text, /Return units:0 pcs/);
  assert.match(text, /EMPTY:No delivery inconsistencies/);
  assert.doesNotMatch(text, /ERROR:/);
  assert.doesNotMatch(text, /LOADING:/);
}

transferState = query({
  data: [transferRecord],
  isLoading: false,
  isFetched: true,
  isFetching: true,
  isRefetching: true,
});
returnState = query({
  data: [returnRecord],
  isLoading: false,
  isFetched: true,
  isFetching: true,
  isRefetching: true,
});
{
  const text = renderIssues();
  assert.match(text, /Total inconsistency units:7 pcs/);
  assert.match(text, /Transfer units:3 pcs/);
  assert.match(text, /Return units:4 pcs/);
  assert.match(text, /ROW:TR-1/);
  assert.match(text, /ROW:RET-1/);
  assert.doesNotMatch(text, /LOADING:/);
  assert.doesNotMatch(text, /Total inconsistency units:—/);
}

const eggRecord = {
  ...transferRecord,
  id: 't2',
  transfer_number: 'TR-2',
  product_name: 'Egg',
  difference: 4,
  discrepancy_type: 'missing',
  stock_unit_code: 'half_egg',
};
const fractionRecord = {
  ...returnRecord,
  id: 'r2',
  return_number: 'RET-2',
  difference: -1.5,
  discrepancy_type: 'excess',
  stock_unit_code: 'piece',
};
cutoverState = query({ data: null, isSuccess: true, isLoading: false, isFetched: true });
transferState = query({ data: [transferRecord, eggRecord], isLoading: false, isFetched: true });
returnState = query({ data: [fractionRecord], isLoading: false, isFetched: true });
params = { branchId: 'b1' };
{
  const text = renderIssues();
  assert.match(text, /Transfer units:3 pcs · 2 eggs/);
  assert.match(text, /Return units:1 pc\|/);
  assert.match(text, /Total inconsistency units:4 pcs · 2 eggs/);
  assert.match(text, /COUNT:3 of 3 records/);
  assert.doesNotMatch(text, /ERROR:/);
  assert.doesNotMatch(text, /EMPTY:/);
}
params = {};
{
  const text = renderIssues();
  assert.match(text, /ROW:SM1:4 pcs · 2 eggs · 3 records/);
  assert.match(text, /BRANCHES/);
}
params = { range: 'custom' };
{
  const text = renderIssues();
  assert.match(text, /Total inconsistency units:—/);
  assert.match(text, /Transfer units:—/);
  assert.match(text, /Return units:—/);
  assert.match(text, /EMPTY:Select a date range/);
  assert.doesNotMatch(text, /half-egg/);
  assert.doesNotMatch(text, /eggs/);
  assert.doesNotMatch(text, /EMPTY:No delivery inconsistencies/);
}
transferState = query({ data: [transferRecord, eggRecord], isLoading: false, isFetched: true });
params = { branchId: 'b1' };
{
  const text = renderTransfers();
  assert.match(text, /Total missing items:3 pcs · 2 eggs/);
  assert.match(text, /Total excess items:0/);
  assert.doesNotMatch(text, /Total excess items:0 pcs/);
  assert.match(text, /Discrepancy records:2/);
}

const cutoverAt = '2026-11-22T04:00:00.000Z';
const preEgg = {
  ...eggRecord,
  id: 't-pre',
  transfer_number: 'TR-PRE',
  difference: 5,
  created_at: '2026-11-21T12:00:00.000Z',
};
const postEgg = {
  ...eggRecord,
  id: 't-post',
  transfer_number: 'TR-POST',
  difference: 10,
  created_at: '2026-11-22T05:00:00.000Z',
};
cutoverState = query({ data: cutoverAt, isSuccess: true, isLoading: false, isFetched: true });
transferState = query({ data: [preEgg, postEgg], isLoading: false, isFetched: true });
{
  const text = renderTransfers();
  assert.match(text, /Total missing items:10 eggs/);
  assert.match(text, /Discrepancy records:2/);
  assert.doesNotMatch(text, /half-egg/);
  assert.doesNotMatch(text, /ERROR:/);
}
transferState = query({
  data: [transferRecord, preEgg, postEgg],
  isLoading: false,
  isFetched: true,
});
cutoverState = query({
  isLoading: false,
  isFetched: true,
  isError: true,
  isSuccess: false,
  error: new Error('cutover down'),
});
{
  const text = renderTransfers();
  assert.match(text, /Total missing items:3 pcs · —/);
  assert.doesNotMatch(text, /Total missing items:—/);
  assert.doesNotMatch(text, /half-egg/);
  assert.doesNotMatch(text, /ERROR:/);
  assert.match(text, /Discrepancy records:3/);
}
cutoverState = query({ isLoading: true, isFetching: true, isSuccess: false });
{
  const text = renderTransfers();
  assert.match(text, /Total missing items:3 pcs · —/);
  assert.doesNotMatch(text, /LOADING:Loading transfer discrepancies/);
  assert.doesNotMatch(text, /Total missing items:—/);
  assert.doesNotMatch(text, /eggs/);
}
cutoverState = query({ data: null, isSuccess: true, isLoading: false, isFetched: true });
{
  const text = renderTransfers();
  assert.match(text, /Total missing items:3 pcs · 7 eggs/);
  assert.doesNotMatch(text, /Total missing items:3 pcs · —/);
  assert.match(text, /Discrepancy records:3/);
}

console.log('report_loading_states: ALL PASS');
