// Run with `npm test` in this folder. Needs Java for the Firestore emulator.
import { readFileSync } from 'node:fs';
import { test, before, beforeEach, after } from 'node:test';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  collection, query, where, writeBatch
} from 'firebase/firestore';

let env;

const booking = (extra = {}) => ({
  bookingId: 'FP-1', name: 'Test Rider', phone: '9876543210', email: 'a@b.co',
  package: '10 Laps — Adult Go-Kart', date: '2027-01-05', time: '10:00',
  timeEnd: '10:15', windowSlots: ['10:00'], riders: 1, pricePerRider: 399,
  total: 399, paymentMethod: 'Pay at Venue', status: 'confirmed',
  createdAt: '2027-01-01T00:00:00.000Z', ...extra
});

const slot = { date: '2027-01-05', time: '10:00', duration: 15, package: 'x', booked: true };

const guest = () => env.unauthenticatedContext().firestore();
const as = uid => env.authenticatedContext(uid).firestore();

const seed = data => env.withSecurityRulesDisabled(async ctx => {
  for (const [path, value] of Object.entries(data)) {
    await setDoc(doc(ctx.firestore(), path), value);
  }
});

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-funplex',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed({
    'staff/sam': { role: 'staff' },
    'staff/mia': { role: 'manager' },
    'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara' }),
    'loyalty/cara': { balance: 200 }
  });
});

after(() => env.cleanup());

test('guest can book a free slot the way booking.js does', async () => {
  const db = guest();
  await assertSucceeds(getDoc(doc(db, 'slots/2027-01-05_10:00')));
  const batch = writeBatch(db);
  batch.set(doc(db, 'slots/2027-01-05_10:00'), slot);
  batch.set(doc(db, 'bookings/FP-1'), booking());
  await assertSucceeds(batch.commit());
});

test('guest cannot overwrite or free a taken slot', async () => {
  await seed({ 'slots/2027-01-05_10:00': slot });
  await assertFails(setDoc(doc(guest(), 'slots/2027-01-05_10:00'), slot));
  await assertFails(deleteDoc(doc(guest(), 'slots/2027-01-05_10:00')));
});

test('guest cannot read bookings', async () => {
  await assertFails(getDoc(doc(guest(), 'bookings/FP-9')));
  await assertFails(getDocs(collection(guest(), 'bookings')));
});

test('a new booking cannot carry status, payment or points fields', async () => {
  for (const extra of [
    { status: 'completed' },
    { amountPaid: 399 },
    { pointsEarned: 500 },
    { paymentMethod: 'Cash' },
    { walkin: true },
    { phone: '98765 43210' },
    { customerUid: 'cara' },
    { pointsRequested: 100 }
  ]) {
    await assertFails(setDoc(doc(guest(), 'bookings/FP-1'), booking(extra)));
  }
});

test('signed-in customer can book only under their own id', async () => {
  await assertSucceeds(setDoc(doc(as('cara'), 'bookings/FP-1'),
    booking({ customerUid: 'cara', pointsRequested: 100 })));
  await assertFails(setDoc(doc(as('eve'), 'bookings/FP-2'),
    booking({ bookingId: 'FP-2', customerUid: 'cara' })));
});

test('customer can read own bookings and change only pointsRequested', async () => {
  const db = as('cara');
  await assertSucceeds(getDocs(query(collection(db, 'bookings'), where('customerUid', '==', 'cara'))));
  await assertSucceeds(updateDoc(doc(db, 'bookings/FP-9'), { pointsRequested: 100 }));
  await assertFails(updateDoc(doc(db, 'bookings/FP-9'), { status: 'completed' }));
  await assertFails(updateDoc(doc(db, 'bookings/FP-9'), { total: 1 }));
  await assertFails(updateDoc(doc(as('eve'), 'bookings/FP-9'), { pointsRequested: 100 }));
});

test('customer cannot change points on a paid booking', async () => {
  await seed({ 'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status: 'completed' }) });
  await assertFails(updateDoc(doc(as('cara'), 'bookings/FP-9'), { pointsRequested: 100 }));
});

test('customer cannot change points after arriving', async () => {
  await seed({ 'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status: 'arrived' }) });
  await assertFails(updateDoc(doc(as('cara'), 'bookings/FP-9'), { pointsRequested: 500 }));
});

test('customer can see own balance but never change it', async () => {
  await assertSucceeds(getDoc(doc(as('cara'), 'loyalty/cara')));
  await assertFails(getDoc(doc(as('eve'), 'loyalty/cara')));
  await assertFails(updateDoc(doc(as('cara'), 'loyalty/cara'), { balance: 9999 }));
  await assertFails(setDoc(doc(as('cara'), 'loyalty/cara/ledger/x'),
    { type: 'earn', points: 9999, by: 'cara' }));
});

test('nobody can make themselves staff', async () => {
  await assertFails(setDoc(doc(as('eve'), 'staff/eve'), { role: 'manager' }));
  await assertFails(setDoc(doc(as('sam'), 'staff/sam'), { role: 'manager' }));
});

test('signed-in non-staff cannot use staff powers', async () => {
  await assertFails(getDocs(collection(as('eve'), 'bookings')));
  await assertFails(setDoc(doc(as('eve'), 'blocks/b1'), { date: '2027-01-05' }));
});

const paid = (extra = {}) => ({
  status: 'completed', paymentMethod: 'Cash', amountPaid: 399, lapsAdded: 0,
  pointsRedeemed: 0, pointsEarned: 50, completedAt: '2027-01-05T10:00:00.000Z',
  completedBy: 'sam', ...extra
});

const arrived = () => seed({
  'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status: 'arrived' })
});

// What takePayment in js/settlement.js writes, as one batch
const payBatch = (db, { booking: b = paid(), account, entries }) => {
  const batch = writeBatch(db);
  batch.update(doc(db, 'bookings/FP-9'), b);
  if (account) batch.set(doc(db, 'loyalty/cara'), account, { merge: true });
  for (const [id, entry] of Object.entries(entries || {})) {
    batch.set(doc(db, `loyalty/cara/ledger/${id}`), entry);
  }
  return batch.commit();
};

const earnEntry = (extra = {}) => ({ type: 'earn', points: 50, bookingId: 'FP-9', by: 'sam', at: 'now', ...extra });

test('staff can run the dashboard', async () => {
  const db = as('sam');
  await assertSucceeds(getDocs(collection(db, 'bookings')));
  await assertSucceeds(updateDoc(doc(db, 'bookings/FP-9'), { status: 'arrived' }));
  await assertSucceeds(setDoc(doc(db, 'bookings/FP-WI-1'),
    booking({ bookingId: 'FP-WI-1', walkin: true, paymentMethod: 'Cash', email: '' })));
  await assertSucceeds(setDoc(doc(db, 'blocks/b1'), { date: '2027-01-05' }));
  await assertSucceeds(deleteDoc(doc(db, 'blocks/b1')));
});

test('staff can undo a mis-tap: arrived, no-show and cancelled all go back to confirmed', async () => {
  for (const status of ['arrived', 'no_show', 'cancelled']) {
    await seed({ 'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status }) });
    await assertSucceeds(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'confirmed' }));
  }
});

test('staff cannot mark a booking paid without taking payment', async () => {
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'completed' }));           // not arrived
  await arrived();
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'completed' }));           // no payment fields
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), paid({ pointsEarned: 99999 })));
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), paid({ amountPaid: -5 })));
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), paid({ completedBy: 'mia' })));
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'confirmed', total: 1 })); // other fields
  // Points claimed on the booking need the matching balance change
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), paid()));
});

test('taking payment: booking, balance and ledger move together', async () => {
  await arrived();
  const db = as('sam');
  await assertSucceeds(payBatch(db, {
    account: { balance: 250, lifetimeEarned: 50, lastBookingId: 'FP-9', updatedAt: 'now' },
    entries: { 'FP-9_earn': earnEntry() }
  }));
});

test('taking payment: redeeming 500 points', async () => {
  await seed({
    'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status: 'arrived', pointsRequested: 500 }),
    'loyalty/cara': { balance: 600 }
  });
  await assertSucceeds(payBatch(as('sam'), {
    booking: paid({ lapsAdded: 5, pointsRedeemed: 500 }),
    account: { balance: 150, lifetimeEarned: 50, lastBookingId: 'FP-9', updatedAt: 'now' },
    entries: {
      'FP-9_earn': earnEntry(),
      'FP-9_redeem': { type: 'redeem', points: -500, bookingId: 'FP-9', by: 'sam', at: 'now' }
    }
  }));
});

test('taking payment: balance must match what the booking says', async () => {
  await arrived();
  await assertFails(payBatch(as('sam'), {
    account: { balance: 9999, lifetimeEarned: 50, lastBookingId: 'FP-9', updatedAt: 'now' },
    entries: { 'FP-9_earn': earnEntry() }
  }));
});

test('staff cannot write a balance or ledger entry on their own', async () => {
  const db = as('sam');
  await assertFails(updateDoc(doc(db, 'loyalty/cara'), { balance: 100000 }));
  await assertFails(setDoc(doc(db, 'loyalty/cara'), { balance: 100000, lastBookingId: 'FP-9' }, { merge: true }));
  await assertFails(setDoc(doc(db, 'loyalty/cara/ledger/FP-9_earn'), earnEntry({ points: 99999 })));
  await assertFails(setDoc(doc(db, 'loyalty/cara/ledger/FP-9_earn'), earnEntry()));  // booking not paid
});

test('a payment cannot be replayed to credit the balance twice', async () => {
  await seed({ 'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', ...paid() }) });
  await assertFails(setDoc(doc(as('sam'), 'loyalty/cara'),
    { balance: 250, lifetimeEarned: 50, lastBookingId: 'FP-9' }, { merge: true }));
});

test('a paid booking is locked, even for staff', async () => {
  await seed({ 'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', ...paid() }) });
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'confirmed' }));
  await assertFails(updateDoc(doc(as('mia'), 'bookings/FP-9'), { amountPaid: 0 }));
});

test('ledger is append only and corrections need a manager with a reason', async () => {
  const adjust = (extra) => ({ type: 'adjust', points: 10, by: 'mia', at: 'now', ...extra });
  const correct = (db, id, entry) => {
    const batch = writeBatch(db);
    batch.set(doc(db, `loyalty/cara/ledger/${id}`), entry);
    batch.set(doc(db, 'loyalty/cara'), { balance: 200 + entry.points, lastEntryId: id }, { merge: true });
    return batch.commit();
  };
  await assertFails(correct(as('sam'), 'a1', adjust({ by: 'sam', reason: 'x' })));   // not a manager
  await assertFails(correct(as('mia'), 'a2', adjust()));                              // no reason
  await assertSucceeds(correct(as('mia'), 'a3', adjust({ reason: 'goodwill' })));
  await assertFails(updateDoc(doc(as('mia'), 'loyalty/cara/ledger/a3'), { points: 99 }));
  await assertFails(deleteDoc(doc(as('mia'), 'loyalty/cara/ledger/a3')));
  // The same entry cannot be used again to move the balance
  await assertFails(setDoc(doc(as('mia'), 'loyalty/cara'), { balance: 220, lastEntryId: 'a3' }, { merge: true }));
});

test('points need the full list price recorded as collected', async () => {
  await arrived();
  const pay = extra => payBatch(as('sam'), {
    booking: paid(extra),
    account: { balance: 200 + (extra.pointsEarned ?? 50), lifetimeEarned: extra.pointsEarned ?? 50, lastBookingId: 'FP-9', updatedAt: 'now' }
  });
  await assertFails(pay({ amountPaid: 0 }));
  await assertFails(pay({ amountPaid: 398 }));
  await assertFails(pay({ pointsEarned: 100 }));
  await assertSucceeds(pay({}));
});

test('staff cannot create a booking for a points account', async () => {
  await assertFails(setDoc(doc(as('sam'), 'bookings/FP-WI-2'),
    booking({ bookingId: 'FP-WI-2', walkin: true, customerUid: 'cara' })));
});

test('pointsHeld is set only on arrival, and only for requested points', async () => {
  const ref = doc(as('sam'), 'bookings/FP-9');
  await assertFails(updateDoc(ref, { status: 'no_show', pointsHeld: 0 }));
  await assertFails(updateDoc(ref, { status: 'arrived', pointsHeld: 500 }));   // not requested
  await assertSucceeds(updateDoc(ref, { status: 'arrived', pointsHeld: 0 }));
  await assertFails(updateDoc(ref, { pointsHeld: 500 }));
});

test('points are redeemed only if requested and held', async () => {
  const redeem = async extra => {
    await seed({
      'bookings/FP-9': booking({ bookingId: 'FP-9', customerUid: 'cara', status: 'arrived', ...extra }),
      'loyalty/cara': { balance: 600 }
    });
    return payBatch(as('sam'), {
      booking: paid({ lapsAdded: 5, pointsRedeemed: 500 }),
      account: { balance: 150, lifetimeEarned: 50, lastBookingId: 'FP-9', updatedAt: 'now' }
    });
  };
  await assertFails(redeem({}));
  await assertFails(redeem({ pointsRequested: 500, pointsHeld: 0 }));
  await assertSucceeds(redeem({ pointsRequested: 500, pointsHeld: 500 }));
});
