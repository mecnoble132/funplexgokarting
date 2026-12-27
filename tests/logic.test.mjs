// Run with `npm run test:logic` in this folder. Needs only Node.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrivedElsewhere, redeemFor, localToday } from '../js/points.js';
import { overlapsAny } from '../js/slot-overlap.js';

const ride = (bookingId, extra = {}) => ({
  bookingId, customerUid: 'cara', status: 'arrived', date: localToday(), pointsRequested: 500, ...extra
});
const ids = list => list.map(b => b.bookingId);

test('payment takes what was recorded at arrival, never more', () => {
  assert.equal(redeemFor(ride('FP-1', { pointsHeld: 500 }), 500, 500), 500);
  assert.equal(redeemFor(ride('FP-1', { pointsHeld: 0 }), 5000), 0);
  assert.equal(redeemFor(ride('FP-1', { pointsHeld: 500 }), 400), 0);
});

test('before anything is recorded, other bookings\' points are left alone', () => {
  assert.equal(redeemFor(ride('FP-1', { status: 'confirmed', pointsHeld: 500 }), 500, 500), 0);
  assert.equal(redeemFor(ride('FP-1', { status: 'confirmed' }), 500), 500);
  assert.equal(redeemFor(ride('FP-1', { pointsRequested: 0 }), 500), 0);
});

test('a booking with nothing recorded still counts against a recorded one', () => {
  const old = ride('FP-1');
  const recorded = ride('FP-2', { pointsHeld: 0 });
  assert.deepEqual(ids(arrivedElsewhere(recorded, [old, recorded])), ['FP-1']);
  const next = ride('FP-3', { status: 'confirmed' });
  assert.deepEqual(ids(arrivedElsewhere(next, [old])), ['FP-1']);
});

test('between two unrecorded bookings only one goes first', () => {
  const all = [ride('FP-1'), ride('FP-2')];
  assert.deepEqual(ids(arrivedElsewhere(all[0], all)), []);
  assert.deepEqual(ids(arrivedElsewhere(all[1], all)), ['FP-1']);
});

test('past, paid, other customers and guests hold nothing', () => {
  const me = ride('FP-1', { status: 'confirmed' });
  assert.deepEqual(arrivedElsewhere(me, [
    ride('FP-2', { status: 'completed' }),
    ride('FP-3', { customerUid: 'eve' }),
    ride('FP-4', { date: '2020-01-01' })
  ]), []);
  assert.deepEqual(arrivedElsewhere(ride('FP-5', { customerUid: undefined }), [ride('FP-1')]), []);
});

test('reinstating checks time ranges and blocks, not just start times', () => {
  const clash = (slots, blocks = []) => overlapsAny(['10:00'], 15, slots, blocks);
  assert.equal(clash([{ time: '10:10', duration: 10 }]), true);
  assert.equal(clash([{ time: '10:15', duration: 15 }]), false);
  assert.equal(clash([], [{ startTime: '09:00', endTime: '10:05' }]), true);
  assert.equal(clash([], [{ startTime: '11:00', endTime: '12:00' }]), false);
});

test('the rules price list matches the staff screen and booking page', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const prices = (text, pattern) =>
    Object.fromEntries([...text.matchAll(pattern)].map(m => [m[1], Number(m[2])]));
  const inCode = /name: "([^"]+)", price: (\d+)/g;
  const rules = prices(read('../firestore.rules'), /'([^']+Kart)': (\d+)/g);
  assert.deepEqual(rules, prices(read('../js/admin.js'), inCode));
  assert.deepEqual(rules, prices(read('../js/booking.js'), inCode));
});
