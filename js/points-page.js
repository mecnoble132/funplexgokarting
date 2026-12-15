// ============================================
//  MY POINTS PAGE — balance, history, use points on a booking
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
  updateDoc,
  onSnapshot,
  query,
  where
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import {
  LOYALTY_ENABLED,
  IN_APP_BROWSER,
  redeemablePoints,
  reservedPoints,
  isUpcoming,
  REWARD_LAPS
} from './points.js';
import { escapeHtml } from './escape-html.js';

const $ = id => document.getElementById(id);

let user = null;
let balance = null;
let bookings = null;
let listeners = [];

if (LOYALTY_ENABLED) start();
else {
  $('points-loading').hidden = true;
  $('points-off').hidden = false;
}

function start() {
  const auth = getAuth(app);

  $('points-signin').addEventListener('click', async () => {
    showError('');
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
      console.error(e);
      showError(e.code === 'auth/popup-blocked'
        ? 'Your browser blocked the sign-in window. Allow pop-ups and try again.'
        : 'Sign-in failed. Please try again.');
    }
  });
  $('points-signout').addEventListener('click', () => signOut(auth));

  onAuthStateChanged(auth, current => {
    listeners.forEach(stop => stop());
    listeners = [];
    user = current;
    balance = null;
    bookings = null;
    $('points-bookings').innerHTML = '';
    $('points-history').innerHTML = '';
    showError('');

    const inApp = !user && IN_APP_BROWSER.test(navigator.userAgent);
    $('points-loading').hidden = true;
    $('points-signed-out').hidden = !!user || inApp;
    $('points-in-app').hidden = !inApp;
    $('points-account').hidden = !user;
    if (!user) return;

    $('points-user').textContent = user.email || user.displayName || '';
    $('points-balance').textContent = '…';
    listen(user.uid);
  });
}

// Live, so the balance changes as soon as staff take payment
function listen(uid) {
  const failed = e => {
    console.error(e);
    showError('Could not load your points. Check your connection and reload.');
  };

  listeners.push(onSnapshot(doc(db, 'loyalty', uid), account => {
    balance = account.exists() ? account.data().balance || 0 : 0;
    $('points-balance').textContent = balance;
    renderBookings();
  }, failed));

  listeners.push(onSnapshot(query(collection(db, 'bookings'), where('customerUid', '==', uid)), snap => {
    const own = [];
    snap.forEach(d => own.push({ ...d.data(), bookingId: d.id }));
    bookings = own;
    renderBookings();
  }, failed));

  listeners.push(onSnapshot(collection(db, 'loyalty', uid, 'ledger'), snap => {
    const entries = [];
    snap.forEach(d => entries.push(d.data()));
    renderHistory(entries);
  }, failed));
}

function renderBookings() {
  if (balance === null || bookings === null) return;

  const upcoming = bookings.filter(isUpcoming)
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

  if (!upcoming.length) {
    $('points-bookings').innerHTML = '<p>No upcoming bookings. <a class="loyalty-link" href="booking.html">Book a ride</a></p>';
    return;
  }

  $('points-bookings').replaceChildren(...upcoming.map(bookingCard));
}

function bookingCard(b) {
  const total = Number(b.total) || 0;
  const available = Math.max(0, balance - reservedPoints(bookings, b.bookingId));
  const spendable = redeemablePoints(available);
  const used = spendable && b.pointsRequested >= spendable ? spendable : 0;

  const card = document.createElement('div');
  card.className = 'points-card';
  card.innerHTML = `
    <strong>${escapeHtml(b.package)}</strong><br>
    ${escapeHtml(formatDate(b.date))} at ${escapeHtml(b.time)} · ${escapeHtml(b.bookingId)}<br>
    Pay at venue: ₹${total}
    ${used ? `<br><strong>+${REWARD_LAPS} free laps</strong> for ${used} points` : ''}
    ${!used && b.pointsRequested > 0
      ? `<br>You asked to use ${escapeHtml(b.pointsRequested)} points here, but your other bookings or balance do not leave enough.`
      : ''}
  `;

  // Locked once staff mark the rider as arrived, so the laps given match the points taken
  if (b.status !== 'confirmed') return card;
  if (b.pointsRequested > 0) card.append(button('Remove points', () => setPoints(b.bookingId, 0)));
  if (spendable && !used) {
    card.append(button(`Use ${spendable} points for ${REWARD_LAPS} extra laps`,
      () => setPoints(b.bookingId, spendable)));
  }
  return card;
}

function button(label, onClick) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'form-back-btn';
  el.textContent = label;
  el.addEventListener('click', () => {
    el.disabled = true;
    onClick().finally(() => { el.disabled = false; });
  });
  return el;
}

// Only a request. Staff recheck the balance when they take payment.
async function setPoints(bookingId, points) {
  showError('');
  try {
    await updateDoc(doc(db, 'bookings', bookingId), { pointsRequested: points });
  } catch (e) {
    console.error(e);
    showError('Could not change this booking. It is locked once you have checked in.');
  }
}

function renderHistory(entries) {
  const labels = { earn: 'Earned from a ride', redeem: 'Used for free laps', adjust: 'Correction' };
  entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));

  $('points-history').innerHTML = entries.length
    ? entries.map(e => `
        <li>
          <span>${escapeHtml(new Date(e.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))}
            · ${labels[e.type] || 'Change'}${e.reason ? `: ${escapeHtml(e.reason)}` : ''}</span>
          <strong>${e.points > 0 ? '+' : ''}${escapeHtml(e.points)}</strong>
        </li>`).join('')
    : '<li>Nothing yet. Points appear after your first paid ride.</li>';
}

function formatDate(dateStr) {
  return new Date(dateStr + 'T00:00:00')
    .toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function showError(msg) {
  $('points-error').textContent = msg;
  $('points-error').hidden = !msg;
}
