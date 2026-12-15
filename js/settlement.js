// ============================================
//  TAKING PAYMENT AND MOVING POINTS (staff page)
//  Nothing stored by the customer's browser is trusted for money: the bill is
//  recalculated from the price list and free laps need the points in the balance.
// ============================================

import { doc, collection, runTransaction } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import { REWARD_LAPS, redeemablePoints, pointsForPackage } from './points.js';

export function quoteFor(booking, balance, packages) {
  const pkg = Object.values(packages).find(p => p.name === booking.package);
  const riders = Number(booking.riders);
  const known = !!pkg && Number.isInteger(riders) && riders >= 1 && riders <= 12;

  // An unrecognised package falls back to the stored total, with no points
  const bill = known ? pkg.price * riders : Number(booking.total) || 0;
  const earnsPoints = known && !!booking.customerUid;

  const asked = Number(booking.pointsRequested) || 0;
  const reward = earnsPoints ? redeemablePoints(balance) : 0;
  const redeem = reward && asked >= reward ? reward : 0;

  return {
    bill,
    redeem,
    laps: redeem ? REWARD_LAPS : 0,
    due: bill,
    earn: earnsPoints ? pointsForPackage(booking.package) : 0,
    warning: !known
      ? 'Unknown package. Check the price before collecting.'
      : Number(booking.total) !== bill
        ? `Booking says ₹${Number(booking.total) || 0}, price list says ₹${bill}.`
        : ''
  };
}

// One transaction, so a double tap or a second device cannot credit twice.
// Throws ALREADY_PAID, or AMOUNT_CHANGED if the figures shown are out of date.
export async function takePayment(db, { bookingId, method, expectedDue, expectedRedeem, staffUid, packages }) {
  await runTransaction(db, async tx => {
    const bookingRef = doc(db, 'bookings', bookingId);
    const booking = (await tx.get(bookingRef)).data();
    if (!booking || booking.status !== 'arrived') throw new Error('ALREADY_PAID');

    const uid = booking.customerUid;
    const accountRef = uid ? doc(db, 'loyalty', uid) : null;
    const account = uid ? (await tx.get(accountRef)).data() || {} : {};
    const quote = quoteFor(booking, account.balance || 0, packages);
    if (quote.due !== expectedDue || quote.redeem !== expectedRedeem) throw new Error('AMOUNT_CHANGED');

    const now = new Date().toISOString();
    tx.update(bookingRef, {
      status: 'completed',
      paymentMethod: method,
      amountPaid: quote.due,
      lapsAdded: quote.laps,
      pointsRedeemed: quote.redeem,
      pointsEarned: quote.earn,
      completedAt: now,
      completedBy: staffUid
    });

    if (!uid || (!quote.redeem && !quote.earn)) return;

    tx.set(accountRef, {
      balance: (account.balance || 0) - quote.redeem + quote.earn,
      lifetimeEarned: (account.lifetimeEarned || 0) + quote.earn,
      name: booking.name || '',
      email: booking.email || '',
      phone: booking.phone || '',
      lastBookingId: bookingId,   // firestore.rules ties the balance change to this booking
      updatedAt: now
    }, { merge: true });

    for (const [type, points] of [['redeem', -quote.redeem], ['earn', quote.earn]]) {
      if (!points) continue;
      tx.set(doc(db, 'loyalty', uid, 'ledger', `${bookingId}_${type}`),
        { type, points, bookingId, by: staffUid, at: now });
    }
  });
}

// Manager correction. Throws NEGATIVE_BALANCE rather than overdraw.
export async function adjustPoints(db, { uid, bookingId, points, reason, staffUid }) {
  const entryRef = doc(collection(db, 'loyalty', uid, 'ledger'));
  await runTransaction(db, async tx => {
    const accountRef = doc(db, 'loyalty', uid);
    const account = (await tx.get(accountRef)).data() || {};
    const balance = (account.balance || 0) + points;
    if (balance < 0) throw new Error('NEGATIVE_BALANCE');

    const now = new Date().toISOString();
    tx.set(accountRef, { balance, lastEntryId: entryRef.id, updatedAt: now }, { merge: true });
    tx.set(entryRef, { type: 'adjust', points, reason, bookingId, by: staffUid, at: now });
  });
}
