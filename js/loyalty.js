// ============================================
//  GOOGLE SIGN-IN + POINTS ON THE BOOKING PAGE
//  Guest booking must keep working if anything here fails.
// ============================================

import { app, db } from './firebase-config.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import {
  LOYALTY_ENABLED,
  IN_APP_BROWSER,
  redeemablePoints,
  reservedPoints,
  discountFor,
  pointsEarned
} from './points.js';

const $ = id => document.getElementById(id);

let auth = null;
let user = null;
let available = null;   // null while loading, or if loading failed
let total = 0;
let onChange = () => {};

export function initLoyalty(handleChange) {
  if (!LOYALTY_ENABLED) return;
  onChange = handleChange;
  auth = getAuth(app);

  $('loyalty-box').hidden = false;
  $('my-points-link').hidden = false;
  $('loyalty-signin').addEventListener('click', signIn);
  $('loyalty-signout').addEventListener('click', () => signOut(auth));
  $('loyalty-use').addEventListener('change', onChange);

  onAuthStateChanged(auth, async current => {
    user = current;
    available = null;
    $('loyalty-use').checked = false;
    $('loyalty-error').hidden = true;
    onChange();
    if (!user) return;

    prefill('name', user.displayName);
    prefill('email', user.email);
    await loadBalance(user.uid);
  });
}

// What this booking would cost and earn. Staff recheck all of it at payment.
export function getQuote(billTotal) {
  total = billTotal;
  const spend = user && available !== null && $('loyalty-use').checked
    ? redeemablePoints(available, billTotal)
    : 0;
  const discount = discountFor(spend);
  return {
    uid: user ? user.uid : null,
    points: spend,
    discount,
    due: billTotal - discount,
    earn: user ? pointsEarned(billTotal - discount) : 0
  };
}

export function renderLoyalty() {
  if (!LOYALTY_ENABLED) return;

  const inApp = !user && IN_APP_BROWSER.test(navigator.userAgent);
  $('loyalty-signed-out').hidden = !!user || inApp;
  $('loyalty-in-app').hidden = !inApp;
  $('loyalty-signed-in').hidden = !user;
  if (!user) return;

  $('loyalty-user').textContent = user.email || user.displayName || '';
  $('loyalty-balance').textContent = available === null ? '…' : available;

  const spendable = available === null ? 0 : redeemablePoints(available, total);
  $('loyalty-use-row').hidden = spendable === 0;
  $('loyalty-use-label').textContent = `Use ${spendable} points (₹${discountFor(spendable)} off)`;
}

async function signIn() {
  $('loyalty-error').hidden = true;
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    console.error(e);
    showError(e.code === 'auth/popup-blocked'
      ? 'Your browser blocked the sign-in window. Allow pop-ups and try again.'
      : 'Sign-in failed. You can still book without points.');
  }
}

// Balance minus points already asked for on upcoming bookings
async function loadBalance(uid) {
  try {
    const [account, bookings] = await Promise.all([
      getDoc(doc(db, 'loyalty', uid)),
      getDocs(query(collection(db, 'bookings'), where('customerUid', '==', uid)))
    ]);
    if (user?.uid !== uid) return;

    const own = [];
    bookings.forEach(d => own.push({ ...d.data(), bookingId: d.id }));

    const balance = account.exists() ? account.data().balance || 0 : 0;
    available = Math.max(0, balance - reservedPoints(own));
    onChange();
  } catch (e) {
    console.error(e);
    if (user?.uid === uid) showError('Could not load your points. You can still book.');
  }
}

function showError(msg) {
  $('loyalty-error').textContent = msg;
  $('loyalty-error').hidden = false;
}

function prefill(id, value) {
  if (value && !$(id).value) $(id).value = value;
}
