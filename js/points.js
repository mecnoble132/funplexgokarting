// ============================================
//  LOYALTY POINTS RULES — shared by booking and admin pages
// ============================================

// Master switch for the loyalty programme. Needs Google sign-in turned on and
// firestore.rules published (see README).
export const LOYALTY_ENABLED = false;

// Points are earned once per paid booking, whatever the number of riders
export const STARTER_PACKAGE = '10 Laps — Adult Go-Kart';  // the ₹399 plan
export const STARTER_POINTS = 50;
export const OTHER_POINTS = 100;            // every other package
export const REWARD_POINTS = 500;           // one reward per booking
export const REWARD_LAPS = 5;               // extra laps, for one rider

export function pointsForPackage(name) {
  return name === STARTER_PACKAGE ? STARTER_POINTS : OTHER_POINTS;
}

// Points that can be spent on one booking with this balance
export function redeemablePoints(balance) {
  return balance >= REWARD_POINTS ? REWARD_POINTS : 0;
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

// Today's other arrived bookings that may be using this customer's points.
// Past unpaid ones are left out, as they are on the customer's own pages.
export function arrivedElsewhere(booking, bookings) {
  if (!booking.customerUid) return [];
  // pointsHeld is missing on bookings marked arrived by an older page. Between
  // two of those, the lower booking ID goes first.
  const legacy = b => b.status === 'arrived' && b.pointsHeld === undefined;
  return bookings.filter(other =>
    other.customerUid === booking.customerUid
    && other.bookingId !== booking.bookingId
    && other.status === 'arrived'
    && other.date >= localToday()
    && !(legacy(booking) && legacy(other) && other.bookingId > booking.bookingId));
}

// Points to take for this booking. Once arrived, pointsHeld records what staff
// were told to give, so payment never takes more than that. claimed = points
// held by other bookings, used only while nothing is recorded.
export function redeemFor(booking, balance, claimed = 0) {
  const held = booking.status === 'arrived' ? booking.pointsHeld : undefined;
  if (held !== undefined) return held > 0 && balance >= held ? held : 0;
  const reward = redeemablePoints(balance - claimed);
  return reward && (Number(booking.pointsRequested) || 0) >= reward ? reward : 0;
}

// Points already asked for on upcoming bookings, optionally leaving one out
export function reservedPoints(bookings, exceptId) {
  return bookings
    .filter(b => isUpcoming(b) && b.bookingId !== exceptId)
    .reduce((sum, b) => sum + (b.pointsRequested || 0), 0);
}
