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

test('staff can run the dashboard', async () => {
  const db = as('sam');
  await assertSucceeds(getDocs(collection(db, 'bookings')));
  await assertSucceeds(updateDoc(doc(db, 'bookings/FP-9'), { status: 'completed' }));
  await assertSucceeds(setDoc(doc(db, 'bookings/FP-WI-1'),
    booking({ bookingId: 'FP-WI-1', walkin: true, paymentMethod: 'Cash', email: '' })));
  await assertSucceeds(setDoc(doc(db, 'blocks/b1'), { date: '2027-01-05' }));
  await assertSucceeds(deleteDoc(doc(db, 'blocks/b1')));
});

test('a paid booking is locked, even for staff', async () => {
  await assertSucceeds(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'completed' }));
  await assertFails(updateDoc(doc(as('sam'), 'bookings/FP-9'), { status: 'confirmed' }));
  await assertFails(updateDoc(doc(as('mia'), 'bookings/FP-9'), { amountPaid: 0 }));
});

test('ledger is append only and corrections need a manager with a reason', async () => {
  const entry = (extra) => ({ points: 10, by: 'sam', ...extra });
  await assertSucceeds(setDoc(doc(as('sam'), 'loyalty/cara/ledger/FP-9_earn'), entry({ type: 'earn' })));
  await assertFails(updateDoc(doc(as('sam'), 'loyalty/cara/ledger/FP-9_earn'), { points: 99 }));
  await assertFails(deleteDoc(doc(as('mia'), 'loyalty/cara/ledger/FP-9_earn')));
  await assertFails(setDoc(doc(as('sam'), 'loyalty/cara/ledger/a1'), entry({ type: 'adjust', reason: 'x' })));
  await assertFails(setDoc(doc(as('mia'), 'loyalty/cara/ledger/a2'), entry({ type: 'adjust', by: 'mia' })));
  await assertSucceeds(setDoc(doc(as('mia'), 'loyalty/cara/ledger/a3'),
    entry({ type: 'adjust', by: 'mia', reason: 'goodwill' })));
});
