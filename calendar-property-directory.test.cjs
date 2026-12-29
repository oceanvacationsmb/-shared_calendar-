const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mergeProperties } = require('./calendar-property-directory');
test('empty property needs no fabricated reservation and existing bookings are preserved', () => {
  const existing = { listingId: 'old', nickname: '1704', bookings: [{ checkIn: '2026-12-28' }] };
  const directory = [{ listingId: 'new', nickname: '120-14', city: 'North Myrtle Beach' }, { listingId: 'old', nickname: '1704' }];
  const result = mergeProperties([existing], directory, '2026-12-28', '2027-01-01', bookings => { assert.equal(bookings.length, 0); return []; });
  assert.equal(result.length, 2);
  assert.deepEqual(result.find(p => p.listingId === 'new').bookings, []);
  assert.equal(result.find(p => p.listingId === 'old'), existing);
  assert.equal(existing.bookings.length, 1);
});
