import assert from 'node:assert/strict';
import { loadTs } from './_load_ts.mjs';

const format = loadTs('src/lib/format.ts');
const reports = loadTs('src/features/reports/reportDisplay.ts');

const midnight = '2026-11-29T16:00:00.000Z';
const beforeMidnight = '2026-11-29T15:59:00.000Z';
const zones = ['Asia/Manila', 'UTC', 'America/Los_Angeles'];

assert.equal(format.formatDate(midnight), 'Nov 30, 2026, 12:00 AM');
assert.equal(format.formatDate(beforeMidnight), 'Nov 29, 2026, 11:59 PM');
assert.equal(format.formatDateShort(midnight), 'Nov 30, 12:00 AM');
assert.equal(format.formatManilaClock(midnight), '12:00 AM');
assert.equal(format.formatManilaClock(beforeMidnight), '11:59 PM');

for (const timeZone of zones) {
  const shown = new Intl.DateTimeFormat('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(midnight));
  if (timeZone === 'Asia/Manila') assert.equal(shown, format.formatDate(midnight));
  else assert.notEqual(shown, format.formatDate(midnight));
}

assert.equal(format.formatDate(null), 'Pending');
assert.equal(format.formatDate(''), 'Pending');
assert.equal(format.formatDate('not-a-timestamp'), 'Pending');
assert.equal(format.formatDateShort(null), 'Pending');
assert.equal(format.formatManilaClock(null), '—');
assert.equal(format.formatManilaClock('not-a-timestamp'), '—');

const dateZones = ['Asia/Manila', 'UTC', 'America/Los_Angeles', 'Pacific/Auckland', 'Pacific/Kiritimati'];

function utcDateLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

for (const dateStr of ['2026-11-29', '2026-01-31', '2026-02-28', '2026-11-30', '2026-12-31', '2024-02-29']) {
  const label = format.formatManilaDate(dateStr);
  const [y, m, d] = dateStr.split('-').map(Number);
  assert.equal(label, utcDateLabel(dateStr));
  assert.doesNotMatch(label, /\d:\d/);
  const noonUtc = new Date(Date.UTC(y, m - 1, d, 12));
  for (const timeZone of dateZones) {
    const deviceNoon = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone }).format(noonUtc);
    if (timeZone === 'Pacific/Kiritimati' || timeZone === 'Pacific/Auckland') {
      assert.notEqual(deviceNoon, label, `${dateStr} ${timeZone}`);
    } else {
      assert.equal(deviceNoon, label, `${dateStr} ${timeZone}`);
    }
  }
}

assert.equal(format.formatManilaDate('2026-11-29'), 'Nov 29, 2026');
assert.equal(format.formatManilaDate('2026-12-31'), 'Dec 31, 2026');
assert.equal(format.formatManilaDate(''), '');
assert.equal(format.formatManilaDate('not-a-date'), 'not-a-date');
assert.equal(format.formatManilaDate('2026-11'), '2026-11');
assert.equal(format.formatManilaDate('2026-00-01'), '2026-00-01');

const businessDate = '2026-11-29';
assert.equal(format.toStartOfDayManila(businessDate), '2026-11-29T00:00:00+08:00');
assert.equal(format.toNextDayStartManila(businessDate), '2026-11-30T00:00:00+08:00');
assert.equal(format.toStartOfDayManila(''), undefined);
assert.equal(format.isReportRangeReady('custom', undefined, undefined), false);
assert.equal(format.isReportRangeReady('today'), true);

assert.equal(
  reports.formatShiftTimeRange('2026-11-29T02:00:00.000Z', '2026-11-29T10:00:00.000Z'),
  '10:00 AM – 6:00 PM',
);
assert.equal(
  reports.formatShiftTimeRange(beforeMidnight, midnight),
  'Nov 29, 11:59 PM – Nov 30, 12:00 AM',
);
assert.equal(reports.formatShiftTimeRange('2026-11-29T02:00:00.000Z', null), '10:00 AM – In progress');

console.log('manila_timestamp_format: ALL PASS');
