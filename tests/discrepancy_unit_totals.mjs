import assert from 'node:assert/strict';
import { loadTs } from './_load_ts.mjs';

const issues = loadTs('src/features/reports/discrepancyOverview.ts');

const branch = (id, name) => ({ id, name, is_main_branch: false, is_active: true });

function row(partial) {
  return {
    branch_id: 'sm1',
    branch_name: 'SM1',
    status: 'open',
    difference: 0,
    stock_unit_code: 'piece',
    ...partial,
  };
}

assert.equal(issues.formatDiscrepancyQuantityTotal([]), '0');
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: 3, stock_unit_code: 'piece' })]),
  '3 pcs',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: 1, stock_unit_code: null })]),
  '1 pc',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 2, stock_unit_code: 'piece' }),
    row({ difference: 1, stock_unit_code: null }),
  ]),
  '3 pcs',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 4, stock_unit_code: 'half_egg' }),
    row({ difference: 2, stock_unit_code: 'half_egg' }),
  ]),
  '—',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: 1, stock_unit_code: 'half_serving' })]),
  '0.5 servings',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 3, stock_unit_code: 'piece' }),
    row({ difference: 2, stock_unit_code: 'half_egg' }),
    row({ difference: 4, stock_unit_code: 'quarter_serving' }),
    row({ difference: 2, stock_unit_code: 'half_serving' }),
  ]),
  '3 pcs · — · 2 servings',
);

const mixed = [
  row({ difference: 3, stock_unit_code: 'piece', status: 'open' }),
  row({ difference: 4, stock_unit_code: 'half_egg', status: 'open' }),
  row({ difference: -1.5, stock_unit_code: 'piece', status: 'resolved' }),
];
assert.equal(issues.formatDiscrepancyQuantityTotal(mixed), '4.5 pcs · —');
assert.equal(
  issues.formatDiscrepancyQuantityTotal(mixed.filter((item) => item.difference > 0)),
  '3 pcs · —',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal(mixed.filter((item) => item.difference < 0)),
  '1.5 pcs',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 0.5, stock_unit_code: 'piece' }),
    row({ difference: 0.5, stock_unit_code: 'piece' }),
    row({ difference: 1.5, stock_unit_code: 'piece' }),
  ]),
  '2.5 pcs',
);

const totals = issues.summarizeIssueRecords(
  [row({ difference: 3, stock_unit_code: 'piece' }), row({ difference: -2, stock_unit_code: 'half_egg' })],
  [row({ difference: 5, stock_unit_code: 'piece', branch_id: 'sm2', branch_name: 'SM2' })],
);
assert.deepEqual(totals, {
  totalUnits: '8 pcs · —',
  transferUnits: '3 pcs · —',
  returnUnits: '5 pcs',
  openCount: 3,
  resolvedCount: 0,
  recordCount: 3,
});

const sm2Only = issues.summarizeIssueRecords(
  [],
  [row({ difference: 5, stock_unit_code: 'piece', branch_id: 'sm2', branch_name: 'SM2' })],
);
assert.equal(sm2Only.totalUnits, '5 pcs');
assert.equal(sm2Only.recordCount, 1);

const rows = issues.buildIssueBranchRows(
  [
    row({ difference: 3, stock_unit_code: 'piece' }),
    row({ difference: 4, stock_unit_code: 'half_egg' }),
  ],
  [row({ difference: -1.5, stock_unit_code: 'piece' })],
  [branch('sm1', 'SM1'), branch('sm2', 'SM2')],
);
const sm1 = rows.find((item) => item.branchId === 'sm1');
const sm2 = rows.find((item) => item.branchId === 'sm2');
assert.equal(issues.issueBranchMeta(sm1), '4.5 pcs · — · 3 records');
assert.equal(sm1.openCount, 3);
assert.equal(issues.issueBranchMeta(sm2), 'No records in this range');
assert.equal(sm2.quantityLabel, '0');
assert.equal(issues.issueBranchBadge(sm2).label, '—');

const labels = loadTs('src/lib/stockUnitEra.ts');
const cutoverAt = '2026-11-22T04:00:00.000Z';
const known = { cutoverAt, cutoverKnown: true };
const unknown = { cutoverAt, cutoverKnown: false };
const before = '2026-11-21T12:00:00.000Z';
const after = '2026-11-22T05:00:00.000Z';
const preEgg = row({ difference: 5, stock_unit_code: 'half_egg', created_at: before });
const postEgg = row({ difference: 10, stock_unit_code: 'half_egg', created_at: after });
const postHalf = row({ difference: 1, stock_unit_code: 'half_egg', created_at: after });

assert.equal(labels.discrepancyDiffBadgeLabel({
  difference: 5,
  discrepancyType: 'missing',
  stockUnitCode: 'half_egg',
  occurredAt: before,
  cutoverAt,
  cutoverKnown: true,
}), '5 eggs missing');
assert.equal(issues.formatDiscrepancyQuantityTotal([preEgg], known), '5 eggs');
assert.equal(labels.discrepancyDiffBadgeLabel({
  difference: 10,
  discrepancyType: 'missing',
  stockUnitCode: 'half_egg',
  occurredAt: after,
  cutoverAt,
  cutoverKnown: true,
}), '5 eggs missing');
assert.equal(issues.formatDiscrepancyQuantityTotal([postEgg], known), '5 eggs');
assert.equal(issues.formatDiscrepancyQuantityTotal([preEgg, postEgg], known), '10 eggs');
assert.equal(issues.formatDiscrepancyQuantityTotal([preEgg, postHalf], known), '5.5 eggs');
assert.equal(labels.discrepancyDiffBadgeLabel({
  difference: 5,
  discrepancyType: 'missing',
  stockUnitCode: 'half_egg',
  occurredAt: before,
  cutoverAt,
  cutoverKnown: false,
}), '5 half-egg units missing');
assert.equal(issues.formatDiscrepancyQuantityTotal([preEgg, postEgg], unknown), '—');
assert.equal(issues.formatDiscrepancyQuantityTotal([preEgg]), '—');
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 3, stock_unit_code: 'piece' }),
    preEgg,
    row({ difference: 2, stock_unit_code: 'half_serving' }),
  ], unknown),
  '3 pcs · — · 1 serving',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: 3, stock_unit_code: 'piece' })], unknown),
  '3 pcs',
);
const noCutover = { cutoverAt: null, cutoverKnown: true };
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 4, stock_unit_code: 'half_egg', created_at: before }),
  ], noCutover),
  '2 eggs',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 3, stock_unit_code: 'piece' }),
    row({ difference: 4, stock_unit_code: 'half_egg', created_at: before }),
    row({ difference: 2, stock_unit_code: 'half_serving' }),
  ], noCutover),
  '3 pcs · 2 eggs · 1 serving',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: -2, stock_unit_code: 'half_egg', created_at: after })], known),
  '1 egg',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([
    row({ difference: 3, stock_unit_code: 'piece' }),
    preEgg,
    postEgg,
    row({ difference: 2, stock_unit_code: 'half_serving' }),
    row({ difference: 4, stock_unit_code: 'quarter_serving' }),
  ], known),
  '3 pcs · 10 eggs · 2 servings',
);
assert.equal(
  issues.formatDiscrepancyQuantityTotal([row({ difference: 1.5, stock_unit_code: 'half_egg' })]),
  'Invalid quantity',
);

const eraRows = issues.buildIssueBranchRows([preEgg, postEgg], [], [branch('sm1', 'SM1')], known);
assert.equal(issues.issueBranchMeta(eraRows[0]), '10 eggs · 2 records');
assert.equal(eraRows[0].transferRecords, 2);

console.log('discrepancy_unit_totals: ALL PASS');
