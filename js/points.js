// ============================================
//  LOYALTY POINTS RULES — shared by booking and admin pages
// ============================================

// Keep false until the staff screen can apply points (Phase 2). Turning it on
// earlier would promise customers a discount that staff cannot see.
export const LOYALTY_ENABLED = false;

export const RUPEES_PER_POINT_EARNED = 10;  // 1 point per ₹10 paid
export const BLOCK_POINTS = 100;            // points are spent in blocks
export const BLOCK_VALUE = 50;              // ₹ off per block
export const MAX_SHARE_OF_BILL = 0.5;       // points cover at most half

// Most points that can be spent on this bill with this balance
export function redeemablePoints(balance, total) {
  const byBalance = Math.floor(balance / BLOCK_POINTS);
  const byBill = Math.floor((total * MAX_SHARE_OF_BILL) / BLOCK_VALUE);
  return Math.max(0, Math.min(byBalance, byBill)) * BLOCK_POINTS;
}

export function discountFor(points) {
  return (points / BLOCK_POINTS) * BLOCK_VALUE;
}

export function pointsEarned(amountPaid) {
  return Math.floor(amountPaid / RUPEES_PER_POINT_EARNED);
}

// Google refuses sign-in inside the browsers built into these apps
export const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|Instagram|Line\/|; wv\)/i;

export function localToday() {
  return new Date().toLocaleDateString('en-CA');  // YYYY-MM-DD
}

// A booking that has not happened yet, so points can still be put on it
export function isUpcoming(booking) {
  return ['confirmed', 'arrived'].includes(booking.status) && booking.date >= localToday();
}

// Points already asked for on upcoming bookings, optionally leaving one out
export function reservedPoints(bookings, exceptId) {
  return bookings
    .filter(b => isUpcoming(b) && b.bookingId !== exceptId)
    .reduce((sum, b) => sum + (b.pointsRequested || 0), 0);
}
