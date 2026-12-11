// ============================================
//  TAKING PAYMENT AND MOVING POINTS (staff page)
//  Nothing stored by the customer's browser is trusted for money: the bill is
//  recalculated from the price list and points are limited by the real balance.
// ============================================

import { doc, collection, runTransaction } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import { BLOCK_POINTS, redeemablePoints, discountFor, pointsEarned } from './points.js';

export function quoteFor(booking, balance, packages) {
  const pkg = Object.values(packages).find(p => p.name === booking.package);
  const riders = Number(booking.riders);
  const known = !!pkg && Number.isInteger(riders) && riders >= 1 && riders <= 12;

  // An unrecognised package falls back to the stored total, with no points
  const bill = known ? pkg.price * riders : Number(booking.total) || 0;
  const earnsPoints = known && !!booking.customerUid;

  const asked = Math.floor((Number(booking.pointsRequested) || 0) / BLOCK_POINTS) * BLOCK_POINTS;
  const redeem = earnsPoints ? Math.max(0, Math.min(asked, redeemablePoints(balance, bill))) : 0;
  const discount = discountFor(redeem);
  const due = bill - discount;

  return {
    bill,
    redeem,
    discount,
    due,
    earn: earnsPoints ? pointsEarned(due) : 0,
    warning: !known
      ? 'Unknown package. Check the price before collecting.'
      : Number(booking.total) !== bill
        ? `Booking says ₹${Number(booking.total) || 0}, price list says ₹${bill}.`
        : ''
  };
}

// One transaction, so a double tap or a second device cannot credit twice.
// Throws ALREADY_PAID, or AMOUNT_CHANGED if the figure shown is out of date.
export async function takePayment(db, { bookingId, method, expectedDue, staffUid, packages }) {
  await runTransaction(db, async tx => {
    const bookingRef = doc(db, 'bookings', bookingId);
    const booking = (await tx.get(bookingRef)).data();
    if (!booking || booking.status !== 'arrived') throw new Error('ALREADY_PAID');

    const uid = booking.customerUid;
    const accountRef = uid ? doc(db, 'loyalty', uid) : null;
    const account = uid ? (await tx.get(accountRef)).data() || {} : {};
    const quote = quoteFor(booking, account.balance || 0, packages);
    if (quote.due !== expectedDue) throw new Error('AMOUNT_CHANGED');

    const now = new Date().toISOString();
    tx.update(bookingRef, {
      status: 'completed',
      paymentMethod: method,
      amountPaid: quote.due,
      discount: quote.discount,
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
    tx.set(accountRef, { balance, updatedAt: now }, { merge: true });
    tx.set(entryRef, { type: 'adjust', points, reason, bookingId, by: staffUid, at: now });
  });
}
