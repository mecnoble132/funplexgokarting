// ============================================
//  LOYALTY POINTS RULES — shared by booking and admin pages
// ============================================

// Keep false until the staff screen can apply points (Phase 2). Turning it on
// earlier would promise customers free laps that staff cannot see.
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

// Points already asked for on upcoming bookings, optionally leaving one out
export function reservedPoints(bookings, exceptId) {
  return bookings
    .filter(b => isUpcoming(b) && b.bookingId !== exceptId)
    .reduce((sum, b) => sum + (b.pointsRequested || 0), 0);
}
