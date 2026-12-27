// ============================================
//  ADMIN DASHBOARD — FunPlex Go Karting
// ============================================

import { firebaseConfig } from './firebase-config.js';
import { normalizePhone } from './phone.js';
import { escapeHtml } from './escape-html.js';
import { quoteFor, takePayment, adjustPoints } from './settlement.js';
import { REWARD_POINTS, arrivedElsewhere, redeemFor } from './points.js';
import { overlapsAny } from './slot-overlap.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
  query,
  where,
  orderBy
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";

// A separate app instance, so a customer signing in with Google on the booking
// page in the same browser does not replace the staff session
const app = initializeApp(firebaseConfig, 'staff');
const db = getFirestore(app);

// ── CONFIG ───────────────────────────────────

const PACKAGES = {
  "adult_10": { name: "10 Laps — Adult Go-Kart", price: 399, duration: 15 },
  "adult_15": { name: "15 Laps — Adult Go-Kart", price: 499, duration: 20 },
  "adult_20": { name: "20 Laps — Adult Go-Kart", price: 599, duration: 25 },
  "adult_25": { name: "25 Laps — Adult Go-Kart", price: 799, duration: 30 },
  "two_seater_5": { name: "05 Laps — Two Seater Kart", price: 549, duration: 10 },
  "two_seater_10": { name: "10 Laps — Two Seater Kart", price: 749, duration: 15 },
  "two_seater_15": { name: "15 Laps — Two Seater Kart", price: 949, duration: 20 }
};

const KARTS = 4;
const MAX_RIDERS = 12;
const OPEN_TIME = 10 * 60;  // 10:00 AM
const CLOSE_TIME = 22 * 60; // 10:00 PM

function slotsNeeded(riders, pkgId) {
  const isTwoSeater = pkgId && pkgId.startsWith('two_seater');
  const capacity = isTwoSeater ? 1 : KARTS;
  return Math.ceil(riders / capacity);
}

// Generate consecutive slot times starting from a given time
function getWindowSlots(startTime, duration, count) {
  const slots = [];
  let current = timeToMins(startTime);
  for (let i = 0; i < count; i++) {
    slots.push(minsToTime(current));
    current += duration;
  }
  return slots;
}

let autoRefreshInterval = null;
let stopBookingsListener = null;  // null when not listening
let allBookings = [];
let loaded = false;         // true once the listener has delivered bookings
let renderTimer = null;
let waiting = [];           // callers waiting for the first render
let staffRole = 'staff';
const balances = new Map();      // customer uid -> points balance, if loaded
const balanceListeners = new Map();  // customer uid -> unsubscribe
const failedBalances = new Set();

// ── DOM ──────────────────────────────────────

const $ = id => document.getElementById(id);

// ── LOGIN ────────────────────────────────────
// A signed-in account is staff only if staff/{uid} exists. firestore.rules
// enforces the same check, so hiding the dashboard is not the protection.

const auth = getAuth(app);

$('login-btn').addEventListener('click', tryLogin);
['login-email', 'login-password'].forEach(id => {
  $(id).addEventListener('keydown', e => {
    if (e.key === 'Enter') tryLogin();
  });
});

async function tryLogin() {
  const email = $('login-email').value.trim();
  const password = $('login-password').value;
  if (!email || !password) return showLoginError('Enter your email and password.');

  $('login-error').classList.add('hidden');
  $('login-btn').disabled = true;
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (e) {
    console.error(e);
    showLoginError(e.code === 'auth/network-request-failed'
      ? 'No connection. Check the internet and try again.'
      : e.code === 'auth/too-many-requests'
        ? 'Too many attempts. Wait a few minutes.'
        : 'Incorrect email or password.');
  }
  $('login-btn').disabled = false;
}

function showLoginError(msg) {
  $('login-error-msg').textContent = msg;
  $('login-error').classList.remove('hidden');
  $('login-password').value = '';
}

onAuthStateChanged(auth, async user => {
  if (!user) return showLoginScreen();

  try {
    const staff = await getDoc(doc(db, 'staff', user.uid));
    if (!staff.exists()) {
      showLoginError('This account does not have staff access.');
      return signOut(auth);
    }
    staffRole = staff.data().role;
  } catch (e) {
    console.error(e);
    showLoginError('Could not check staff access. Try again.');
    return signOut(auth);
  }

  $('login-error').classList.add('hidden');
  $('login-password').value = '';
  $('login-screen').style.display = 'none';
  $('dashboard').classList.remove('hidden');
  initDashboard();
});

// Removes customer data from the page as well as hiding it
function showLoginScreen() {
  if (autoRefreshInterval) clearInterval(autoRefreshInterval);
  stopListening();
  settleWaiting();
  allBookings = [];
  $('pay-modal').classList.add('hidden');
  $('adjust-modal').classList.add('hidden');
  ['today-list', 'all-list', 'blocks-list'].forEach(id => { $(id).innerHTML = ''; });
  $('walkin-modal').classList.add('hidden');
  $('block-modal').classList.add('hidden');
  $('dashboard').classList.add('hidden');
  $('login-screen').style.display = 'flex';
}

$('logout-btn').addEventListener('click', () => {
  $('login-error').classList.add('hidden');
  signOut(auth);
});

// ── INIT ─────────────────────────────────────

async function initDashboard() {
  setDashDate();
  await watchBookings();
  await loadBlocks();
  if (auth.currentUser) startAutoRefresh();
}

function startAutoRefresh() {
  // Clear any existing interval first
  if (autoRefreshInterval) clearInterval(autoRefreshInterval);
  // Bookings and balances arrive live, so this costs no reads: it moves the
  // lists on at midnight, retries failed balances and reconnects a dropped listener
  autoRefreshInterval = setInterval(async () => {
    failedBalances.forEach(stopWatchingBalance);
    if (stopBookingsListener) renderBookings();
    else await watchBookings(true);
    await loadBlocks(true);
    showRefreshedAt();
  }, 60000);
}

// The Refresh button reads everything again
async function refreshDashboard() {
  const btn = $('refresh-btn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Refreshing...';
  await watchBookings();
  await loadBlocks();
  btn.disabled = false;
  btn.innerHTML = '<i class="fa-solid fa-rotate"></i> Refresh';
  showRefreshedAt();
}

function showRefreshedAt() {
  const now = new Date();
  $('last-refreshed').textContent = `Last refreshed: ${now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
}

function setDashDate() {
  const now = new Date();
  $('dash-date').textContent = now.toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── TABS ─────────────────────────────────────

document.querySelectorAll('.dash-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.dash-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
    tab.classList.add('active');
    $(`tab-${tab.dataset.tab}`).classList.remove('hidden');
  });
});

// ── SEARCH ──────────────────────────────────

const searchInput = $('search-input');
const searchClear = $('search-clear');

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  searchClear.classList.toggle('hidden', q.length === 0);
  applySearch(q);
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.add('hidden');
  applySearch('');
});

function applySearch(query) {
  const q = query.toLowerCase();

  ['today-list', 'all-list'].forEach(listId => {
    const list = $(listId);
    const tab = listId === 'today-list' ? 'today' : 'all';
    const noResult = $(`${tab}-no-results`);
    const empty = $(`${tab}-empty`);

    const cards = list.querySelectorAll('.booking-card');
    let visibleCount = 0;

    cards.forEach(card => {
      const text = card.textContent.toLowerCase();
      const match = q === '' || text.includes(q);
      card.style.display = match ? '' : 'none';
      if (match) visibleCount++;
    });

    // Show/hide no results message
    if (cards.length > 0) {
      noResult.classList.toggle('hidden', visibleCount > 0 || q === '');
      empty.classList.toggle('hidden', !(cards.length === 0 && q === ''));
    }
  });
}

// ── DATE FILTER ─────────────────────────────

const filterFrom = $('filter-from');
const filterTo = $('filter-to');
const filterClear = $('filter-clear');

filterFrom.addEventListener('change', applyDateFilter);
filterTo.addEventListener('change', applyDateFilter);

filterClear.addEventListener('click', () => {
  filterFrom.value = '';
  filterTo.value = '';
  applyDateFilter();
});

function applyDateFilter() {
  const from = filterFrom.value;
  const to = filterTo.value;
  const list = $('all-list');
  const empty = $('all-empty');
  const noRes = $('all-no-results');
  const cards = list.querySelectorAll('.booking-card');
  let visible = 0;

  cards.forEach(card => {
    const cardDate = card.dataset.date || '';
    let show = true;
    if (from && cardDate < from) show = false;
    if (to && cardDate > to) show = false;
    // Also respect active search query
    const q = $('search-input').value.trim().toLowerCase();
    if (q && !card.textContent.toLowerCase().includes(q)) show = false;
    card.style.display = show ? '' : 'none';
    if (show) visible++;
  });

  noRes.classList.toggle('hidden', visible > 0 || (cards.length === 0));
  empty.classList.toggle('hidden', cards.length > 0);
}

// ── LOAD BOOKINGS ────────────────────────────
// One live listener feeds both lists. After the first load only changed
// bookings are read, and a customer tapping "use points" shows up straight away.

function stopListening() {
  if (stopBookingsListener) stopBookingsListener();
  stopBookingsListener = null;
  loaded = false;
  clearTimeout(renderTimer);
  renderTimer = null;
  [...balanceListeners.keys()].forEach(stopWatchingBalance);
}

function settleWaiting() {
  waiting.splice(0).forEach(resolve => resolve());
}

function watchBookings(silent = false) {
  if (!silent) {
    $('today-loading').style.display = 'flex';
    $('all-loading').style.display = 'flex';
  }
  stopListening();

  // A later call replaces the listener, so whichever renders next answers everyone
  return new Promise(resolve => {
    waiting.push(resolve);
    stopBookingsListener = onSnapshot(collection(db, 'bookings'), snap => {
      loaded = true;
      allBookings = snap.docs.map(d => ({ ...d.data(), bookingId: d.id }));
      renderBookings();
    }, e => {
      stopBookingsListener = null;
      showLoadError(e);
    });
  });
}

function showLoadError(e) {
  console.error(e);
  loaded = false;  // a late balance must not redraw over the message
  ['today', 'all'].forEach(tab => {
    $(`${tab}-loading`).style.display = 'none';
    $(`${tab}-list`).innerHTML = '<p style="color:var(--gray); font-family:Rajdhani,sans-serif; padding:20px 0;">Error loading bookings.</p>';
  });
  settleWaiting();
}

// Balances are live too, so a correction made on another device shows at once.
// Cards are drawn without waiting for them.
function watchBalances(uids) {
  [...balanceListeners.keys()].filter(uid => !uids.has(uid)).forEach(stopWatchingBalance);
  uids.forEach(uid => {
    if (balanceListeners.has(uid)) return;
    balanceListeners.set(uid, onSnapshot(doc(db, 'loyalty', uid), account => {
      // Offline, a missing cached document does not mean a zero balance
      if (account.metadata.fromCache && !account.exists()) return;
      balances.set(uid, account.exists() ? account.data().balance || 0 : 0);
      scheduleRender();
    }, e => {
      console.error(e);
      balances.delete(uid);
      failedBalances.add(uid);  // retried by the timer
      scheduleRender();
    }));
  });
}

function stopWatchingBalance(uid) {
  balanceListeners.get(uid)?.();
  balanceListeners.delete(uid);
  failedBalances.delete(uid);
  balances.delete(uid);
}

// Many balances arrive together; draw once for all of them
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderBookings();
  }, 100);
}

const isOpenBooking = b => b.status === 'confirmed' || b.status === 'arrived';

function renderBookings() {
  if (!loaded || !auth.currentUser) return;
  try {
    // Only unpaid bookings show a balance
    watchBalances(new Set(allBookings.filter(isOpenBooking).map(b => b.customerUid).filter(Boolean)));

    // Sort by date desc, then time desc — latest first
    allBookings.sort((a, b) => {
      if (b.date !== a.date) return b.date.localeCompare(a.date);
      return b.time.localeCompare(a.time);
    });
    const today = allBookings.filter(b => b.date === todayStr());

    ['today', 'all'].forEach(tab => { $(`${tab}-loading`).style.display = 'none'; });
    $('today-empty').classList.toggle('hidden', today.length > 0);
    $('all-empty').classList.toggle('hidden', allBookings.length > 0);
    $('today-list').replaceChildren(...today.map(createBookingCard));
    $('all-list').replaceChildren(...allBookings.map(createBookingCard));
    updateStats(today);
    $('stat-total').textContent = allBookings.length;

    // Re-apply search and date filter. The date filter goes last, as it checks both.
    const search = $('search-input').value.trim();
    if (search) applySearch(search);
    applyDateFilter();
    settleWaiting();
  } catch (e) {
    showLoadError(e);
  }
}

// ── UPDATE STATS ─────────────────────────────

function updateStats(bookings) {
  const active = bookings.filter(b => b.status !== 'cancelled' && b.status !== 'no_show');
  const riders = active.reduce((sum, b) => sum + (b.riders || 0), 0);

  $('stat-today').textContent = active.length;
  $('stat-riders').textContent = riders;
  updateRevenue();
}

// Money collected today, whatever day the ride was booked for
function updateRevenue() {
  const revenue = allBookings
    .filter(b => b.status === 'completed')
    // Older completed bookings have no completedAt and only a total
    .filter(b => (b.completedAt ? new Date(b.completedAt).toLocaleDateString('en-CA') : b.date) === todayStr())
    .reduce((sum, b) => sum + (b.amountPaid ?? b.total ?? 0), 0);
  $('stat-revenue').textContent = `₹${revenue}`;
}

// ── CREATE BOOKING CARD ──────────────────────

const STATUS_BADGES = {
  confirmed: ['badge-confirmed', 'Confirmed'],
  arrived: ['badge-arrived', 'Arrived'],
  completed: ['badge-completed', 'Paid'],
  no_show: ['badge-noshow', 'No-show'],
  cancelled: ['badge-noshow', 'Cancelled']
};

const ACTION_BUTTONS = {
  arrived: ['btn-complete', 'fa-user-check', 'Arrived'],
  pay: ['btn-complete', 'fa-indian-rupee-sign', 'Take Payment'],
  no_show: ['btn-undo', 'fa-user-xmark', 'No-show'],
  cancel: ['btn-undo', 'fa-ban', 'Cancel Booking'],
  adjust: ['btn-call', 'fa-star', 'Adjust Points'],
  // Recovery from a mis-tap
  undo_arrived: ['btn-undo', 'fa-rotate-left', 'Undo Arrived'],
  undo_no_show: ['btn-undo', 'fa-rotate-left', 'Undo No-show'],
  reinstate: ['btn-undo', 'fa-rotate-left', 'Reinstate Booking']
};

// The status each of the simple buttons moves a booking to
const MOVE_TO = {
  arrived: 'arrived',
  no_show: 'no_show',
  undo_arrived: 'confirmed',
  undo_no_show: 'confirmed'
};

const CANCELLABLE = ['confirmed', 'arrived', 'no_show'];

// Statuses each button may move a booking from
const MOVES_FROM = {
  confirmed: ['arrived', 'no_show'],
  arrived: ['confirmed', 'no_show'],
  no_show: ['confirmed', 'arrived']
};

function actionsFor(b) {
  const actions = [];
  const due = b.date <= todayStr();  // nothing to mark on a future booking
  if (b.status === 'confirmed' && due) actions.push('arrived', 'no_show');
  if (b.status === 'arrived') actions.push('pay', 'no_show', 'undo_arrived');
  if (b.status === 'no_show') actions.push('arrived', 'undo_no_show');  // turned up after all, or a mis-tap
  if (CANCELLABLE.includes(b.status)) actions.push('cancel');
  if (b.status === 'cancelled' && b.date >= todayStr()) actions.push('reinstate');
  if (b.customerUid && staffRole === 'manager') actions.push('adjust');
  return actions;
}

function detail(label, value, extraClass = '') {
  return `<div class="booking-detail ${extraClass}">
    <span class="booking-detail-label">${label}</span>
    <span class="booking-detail-value">${escapeHtml(value)}</span>
  </div>`;
}

// Points that today's other arrived bookings are holding for this customer
function claimsFor(booking, bookings = allBookings) {
  const others = arrivedElsewhere(booking, bookings)
    .filter(o => quoteFor(o, REWARD_POINTS, PACKAGES).redeem);
  return { points: others.length * REWARD_POINTS, ids: others.map(o => o.bookingId) };
}

// What staff need to know about free laps that are not simply "give them"
function lapsNote(b, balance, claims, quote) {
  if (b.status === 'arrived' && b.pointsHeld > 0 && !quote.redeem) {
    return 'Free laps were recorded, but the balance is now too low. No points will be taken.';
  }
  if (quote.redeem || !(b.pointsRequested > 0)) return '';
  // Would the points cover it if nothing else were holding them?
  const unrecorded = { ...b, pointsHeld: undefined };
  if (!redeemFor(unrecorded, balance)) return '';
  if (!redeemFor(unrecorded, balance, claims.points)) {
    return `Free laps for these points are already on ${claims.ids.join(', ')}. Do not add them here.`;
  }
  return b.status === 'arrived'
    ? 'Points are free now. If this rider has not ridden yet, tap Undo Arrived, then Arrived, to add free laps.'
    : '';
}

function createBookingCard(b) {
  const isWalkin = b.walkin === true;
  const isCompleted = b.status === 'completed';
  const isOpen = b.status === 'confirmed' || b.status === 'arrived';
  const [badgeClass, badgeText] = STATUS_BADGES[b.status] || STATUS_BADGES.confirmed;
  const balance = balances.get(b.customerUid);
  const balanceMissing = isOpen && !!b.customerUid && balance === undefined;
  const claims = isOpen ? claimsFor(b) : { points: 0, ids: [] };
  const quote = quoteFor(b, balance || 0, PACKAGES, claims.points);
  const failed = failedBalances.has(b.customerUid);
  const warning = balanceMissing
    ? failed ? 'Could not load points. Press Refresh before taking payment.' : 'Loading points…'
    : [quote.warning, isOpen && lapsNote(b, balance || 0, claims, quote)].filter(Boolean).join(' ');

  const card = document.createElement('div');
  card.className = `booking-card${isCompleted ? ' completed' : ''}${isWalkin ? ' walkin' : ''}`;
  card.dataset.date = b.date;

  const pkgDuration = Object.values(PACKAGES).find(p => p.name === b.package)?.duration || 15;
  const timeEnd = b.timeEnd || minsToTime(timeToMins(b.time) + pkgDuration);

  let money;
  if (isCompleted) {
    money = detail('Collected', `₹${b.amountPaid ?? b.total}`)
      + (b.lapsAdded ? detail('Free laps', `${b.lapsAdded} (${b.pointsRedeemed} points)`) : '')
      + (b.pointsEarned ? detail('Points added', b.pointsEarned) : '');
  } else if (isOpen) {
    money = (b.customerUid ? detail('Points balance', balanceMissing ? (failed ? 'Not loaded' : '…') : balance) : '')
      + (quote.laps ? detail('Give free laps', `+${quote.laps} laps, one rider`, 'amount-due') : '')
      + detail('Amount due', `₹${quote.due}`, 'amount-due');
  } else {
    money = detail('Total', `₹${b.total}`);
  }

  card.innerHTML = `
    <div>
      <div class="booking-top">
        <div>
          <div class="booking-id">${escapeHtml(b.bookingId)}</div>
          <div class="booking-name">${escapeHtml(b.name)}</div>
        </div>
        <div class="booking-badges">
          ${isWalkin ? '<span class="badge badge-walkin">Walk-in</span>' : ''}
          <span class="badge ${badgeClass}">${badgeText}</span>
        </div>
      </div>

      <div class="booking-details" style="margin-top:12px;">
        ${detail('Package', b.package)}
        ${detail('Date', formatDate(b.date))}
        ${detail('Time', `${formatTime(b.time)} – ${formatTime(timeEnd)}`)}
        ${detail('Riders', b.riders)}
        ${b.phone ? detail('Phone', b.phone) : ''}
        ${money}
      </div>
      ${isOpen && warning ? `<p class="booking-warning">${escapeHtml(warning)}</p>` : ''}
    </div>

    <div class="booking-actions" style="margin-top:14px;">
      <a href="tel:${escapeHtml(b.phone)}" class="action-btn btn-call">
        <i class="fa-solid fa-phone"></i> Call
      </a>
      ${actionsFor(b).map(name => {
        const [style, icon, label] = ACTION_BUTTONS[name];
        return `<button class="action-btn ${style}" data-action="${name}">
          <i class="fa-solid ${icon}"></i> ${label}
        </button>`;
      }).join('')}
    </div>
  `;

  card.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      if (action === 'pay' && balanceMissing) alert(warning);
      else if (action === 'pay') openPayModal(b, quote);
      else if (action === 'adjust') openAdjustModal(b);
      else if (action === 'cancel') cancelBooking(b, btn);
      else if (action === 'reinstate') reinstateBooking(b, btn);
      else setStatus(b.bookingId, MOVE_TO[action], btn);
    });
  });

  return card;
}

// ── ARRIVED / NO-SHOW ────────────────────────

// Checked inside a transaction, because the card on screen may be out of date
async function setStatus(bookingId, status, btn) {
  btn.disabled = true;
  try {
    await runTransaction(db, async tx => {
      const ref = doc(db, 'bookings', bookingId);
      const booking = (await tx.get(ref)).data();
      if (!MOVES_FROM[status].includes(booking?.status)) throw new Error('CHANGED');
      const uid = booking.customerUid;
      if (status !== 'arrived' || !uid) return tx.update(ref, { status });
      tx.update(ref, { status, pointsHeld: await pointsToHold(tx, { ...booking, bookingId }) });
    });
  } catch (e) {
    console.error(e);
    btn.disabled = false;
    alert(e.message === 'CHANGED'
      ? 'This booking was changed somewhere else. The list will refresh.'
      : 'Could not save. Refresh and try again.');
  }
}

// The free laps to record on arrival. The customer's other bookings are read in
// the same transaction, so two devices cannot both hold the same points.
async function pointsToHold(tx, booking) {
  const uid = booking.customerUid;
  const others = allBookings.filter(o =>
    o.customerUid === uid && o.bookingId !== booking.bookingId && o.date >= todayStr());
  const [account, ...fresh] = await Promise.all([
    tx.get(doc(db, 'loyalty', uid)),
    ...others.map(o => tx.get(doc(db, 'bookings', o.bookingId)))
  ]);
  const claims = claimsFor(booking, fresh.map(s => ({ ...s.data(), bookingId: s.id })));
  return quoteFor(booking, account.data()?.balance || 0, PACKAGES, claims.points).redeem;
}

// ── CANCEL ───────────────────────────────────
// Frees the time slots. Points asked for on the booking are released with it.

async function cancelBooking(b, btn) {
  if (!confirm(`Cancel ${b.name}'s booking on ${formatDate(b.date)} at ${formatTime(b.time)}? You can reinstate it later if the times are still free.`)) return;
  btn.disabled = true;
  try {
    // Never free a time that another live booking is using
    const sameDay = await getDocs(query(collection(db, 'bookings'), where('date', '==', b.date)));
    const inUse = new Set();
    sameDay.forEach(d => {
      const other = d.data();
      if (d.id !== b.bookingId && other.status !== 'cancelled') {
        (other.windowSlots || []).forEach(t => inUse.add(t));
      }
    });
    const free = (b.windowSlots || []).filter(t => !inUse.has(t));

    await runTransaction(db, async tx => {
      const ref = doc(db, 'bookings', b.bookingId);
      if (!CANCELLABLE.includes((await tx.get(ref)).data()?.status)) throw new Error('NOT_CANCELLABLE');
      tx.update(ref, { status: 'cancelled' });
      free.forEach(t => tx.delete(doc(db, 'slots', `${b.date}_${t}`)));
    });
  } catch (e) {
    console.error(e);
    btn.disabled = false;
    alert('Could not cancel. Refresh and try again.');
  }
}

// Undo a cancel. Takes the time slots back, and refuses if anyone has booked them since.
async function reinstateBooking(b, btn) {
  btn.disabled = true;
  try {
    const pkg = Object.values(PACKAGES).find(p => p.name === b.package);
    const duration = pkg?.duration || 15;

    // Other packages start at other times, so matching slot names is not enough
    const [slots, blocks] = await Promise.all(['slots', 'blocks'].map(async name => {
      const snap = await getDocs(query(collection(db, name), where('date', '==', b.date)));
      return snap.docs.map(d => d.data());
    }));
    if (overlapsAny(b.windowSlots || [], duration, slots, blocks)) throw new Error('SLOT_TAKEN');

    await runTransaction(db, async tx => {
      const ref = doc(db, 'bookings', b.bookingId);
      if ((await tx.get(ref)).data()?.status !== 'cancelled') throw new Error('CHANGED');

      const slotRefs = (b.windowSlots || []).map(t => doc(db, 'slots', `${b.date}_${t}`));
      const taken = (await Promise.all(slotRefs.map(r => tx.get(r)))).some(s => s.exists());
      if (taken) throw new Error('SLOT_TAKEN');

      slotRefs.forEach((r, i) => tx.set(r, {
        date: b.date,
        time: b.windowSlots[i],
        duration,
        package: b.package,
        booked: true
      }));
      tx.update(ref, { status: 'confirmed' });
    });
  } catch (e) {
    console.error(e);
    btn.disabled = false;
    alert(e.message === 'SLOT_TAKEN'
      ? 'Someone has booked that time since. This booking cannot be reinstated.'
      : e.message === 'CHANGED'
        ? 'This booking was changed somewhere else. The list will refresh.'
        : 'Could not reinstate. Refresh and try again.');
  }
}

// ── TAKE PAYMENT ─────────────────────────────

let paying = null;  // { booking, due, redeem }

function openPayModal(b, quote) {
  paying = { booking: b, due: quote.due, redeem: quote.redeem };
  $('pay-name').textContent = b.name;
  $('pay-bill').textContent = `₹${quote.bill}`;
  $('pay-laps').textContent = quote.laps ? `${quote.laps} laps (${quote.redeem} points)` : 'None';
  $('pay-due').textContent = `₹${quote.due}`;
  $('pay-earn').textContent = b.customerUid ? quote.earn : 'None (booked without sign-in)';
  $('pay-warning').textContent = quote.warning;
  showPayError('');
  setPayBusy(false);
  $('pay-modal').classList.remove('hidden');
}

function closePayModal() {
  $('pay-modal').classList.add('hidden');
}

function showPayError(msg) {
  $('pay-error-msg').textContent = msg;
  $('pay-error').classList.toggle('hidden', !msg);
}

function setPayBusy(busy) {
  document.querySelectorAll('[data-pay]').forEach(btn => { btn.disabled = busy; });
}

async function pay(method) {
  setPayBusy(true);
  const { bookingId } = paying.booking;
  // Another rider may have arrived since this box was opened
  const latest = allBookings.find(b => b.bookingId === bookingId) || paying.booking;
  try {
    await takePayment(db, {
      bookingId,
      method,
      expectedDue: paying.due,
      expectedRedeem: paying.redeem,
      claimed: claimsFor(latest).points,
      staffUid: auth.currentUser.uid,
      packages: PACKAGES
    });
    closePayModal();
  } catch (e) {
    console.error(e);
    // Buttons stay disabled for these two: the figure on screen is stale
    if (e.message === 'AMOUNT_CHANGED') {
      showPayError('The amount or free laps changed. Close this and check the booking.');
    } else if (e.message === 'ALREADY_PAID') {
      showPayError('This booking is already paid or no longer marked as arrived.');
    } else {
      showPayError('Could not save. Nothing was recorded. Try again.');
      setPayBusy(false);
    }
  }
}

document.querySelectorAll('[data-pay]').forEach(btn => {
  btn.addEventListener('click', () => pay(btn.dataset.pay));
});
$('pay-close').addEventListener('click', closePayModal);
$('pay-cancel').addEventListener('click', closePayModal);

// ── MANAGER CORRECTION ───────────────────────

let adjusting = null;  // the booking whose customer is being corrected

function openAdjustModal(b) {
  adjusting = b;
  $('adjust-name').textContent = b.name;
  $('adjust-balance').textContent = '…';
  const show = text => { if (adjusting === b) $('adjust-balance').textContent = text; };
  getDoc(doc(db, 'loyalty', b.customerUid)).then(
    account => show(account.data()?.balance || 0),
    e => { console.error(e); show('Not loaded'); });
  $('adjust-points').value = '';
  $('adjust-reason').value = '';
  showAdjustError('');
  $('adjust-submit').disabled = false;
  $('adjust-modal').classList.remove('hidden');
}

function closeAdjustModal() {
  $('adjust-modal').classList.add('hidden');
}

function showAdjustError(msg) {
  $('adjust-error-msg').textContent = msg;
  $('adjust-error').classList.toggle('hidden', !msg);
}

$('adjust-submit').addEventListener('click', async () => {
  const points = Number($('adjust-points').value);
  const reason = $('adjust-reason').value.trim();
  if (!Number.isInteger(points) || points === 0) return showAdjustError('Enter points to add, or a minus number to remove.');
  if (!reason) return showAdjustError('Enter a reason.');

  $('adjust-submit').disabled = true;
  try {
    await adjustPoints(db, {
      uid: adjusting.customerUid,
      bookingId: adjusting.bookingId,
      points,
      reason,
      staffUid: auth.currentUser.uid
    });
    closeAdjustModal();
  } catch (e) {
    console.error(e);
    $('adjust-submit').disabled = false;
    showAdjustError(e.message === 'NEGATIVE_BALANCE'
      ? 'That would take the balance below zero.'
      : 'Could not save. Try again.');
  }
});
$('adjust-close').addEventListener('click', closeAdjustModal);
$('adjust-cancel').addEventListener('click', closeAdjustModal);

// ── WALK-IN MODAL ────────────────────────────

$('add-walkin-btn').addEventListener('click', openWalkinModal);
$('refresh-btn').addEventListener('click', refreshDashboard);
$('modal-close').addEventListener('click', closeWalkinModal);
$('modal-cancel').addEventListener('click', closeWalkinModal);

// Set default date to today
const wiDate = $('wi-date');
wiDate.value = todayStr();
wiDate.min = todayStr();

// When date changes, update min time for today
wiDate.addEventListener('change', updateMinTime);

function updateMinTime() {
  const wiTime = $('wi-time');
  if ($('wi-date').value === todayStr()) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    wiTime.min = `${hh}:${mm}`;
    // Clear time if already selected and now in the past
    if (wiTime.value && wiTime.value < `${hh}:${mm}`) wiTime.value = '';
  } else {
    wiTime.min = ''; // Future dates — no restriction
  }
}

// Auto-calculate total
$('wi-package').addEventListener('change', () => {
  const pkg = $('wi-package').value;
  const isTwoSeater = pkg && pkg.startsWith('two_seater');
  const ridersSelect = $('wi-riders');

  Array.from(ridersSelect.options).forEach(opt => {
    opt.disabled = false;
    const val = parseInt(opt.value);
    const capacity = isTwoSeater ? 1 : KARTS;
    const slots = Math.ceil(val / capacity);
    opt.textContent = `${val} Kart${val > 1 ? 's' : ''}/Rider${val > 1 ? 's' : ''}` + (slots > 1 ? ` (${slots} slots)` : '');
  });

  updateWalkinTotal();
});

$('wi-riders').addEventListener('change', updateWalkinTotal);

function updateWalkinTotal() {
  const pkg = $('wi-package').value;
  const riders = parseInt($('wi-riders').value);
  if (pkg && riders) {
    const price = PACKAGES[pkg].price;
    $('walkin-total').textContent = `Total: ₹${price * riders}`;
  } else {
    $('walkin-total').textContent = '';
  }
}

function openWalkinModal() {
  $('walkin-modal').classList.remove('hidden');
  $('wi-name').focus();
  // Reset form
  $('wi-name').value = '';
  $('wi-phone').value = '';
  $('wi-package').value = '';
  $('wi-riders').value = '1';
  $('wi-date').value = todayStr();
  $('wi-time').value = '';
  $('wi-payment').value = 'Cash';
  $('walkin-total').textContent = '';
  $('modal-error').classList.add('hidden');
  // Apply time restriction for today
  updateMinTime();
}

function closeWalkinModal() {
  $('walkin-modal').classList.add('hidden');
}

// Close on overlay click
$('walkin-modal').addEventListener('click', e => {
  if (e.target === $('walkin-modal')) closeWalkinModal();
});

$('modal-submit').addEventListener('click', async () => {
  const name = $('wi-name').value.trim();
  const phone = normalizePhone($('wi-phone').value);
  const pkg = $('wi-package').value;
  const date = $('wi-date').value;
  const time = $('wi-time').value;
  const riders = parseInt($('wi-riders').value);
  const payment = $('wi-payment').value;

  // Validate
  if (!name) return showModalError('Please enter customer name.');
  if (!phone)
    return showModalError('Please enter a valid 10-digit phone number.');
  if (!pkg) return showModalError('Please select a package.');
  if (!date) return showModalError('Please select a date.');
  if (!time) return showModalError('Please select a time.');

  // Check if selected time is in the past for today
  if (date === todayStr()) {
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const [h, m] = time.split(':').map(Number);
    const selMins = h * 60 + m;
    if (selMins <= nowMins) {
      return showModalError('Selected time has already passed. Please choose a future time.');
    }
  }

  try {
    const pkgData = PACKAGES[pkg];
    const total = pkgData.price * riders;
    const bookingId = `FP-WI-${Date.now()}`;
    const needed = slotsNeeded(riders, pkg);
    const windowSlots = getWindowSlots(time, pkgData.duration, needed);
    const timeEnd = minsToTime(timeToMins(windowSlots[windowSlots.length - 1]) + pkgData.duration);
    const startMins = timeToMins(time);
    const endMins = startMins + (needed * pkgData.duration);

    // 1. Fetch all currently booked slots for this date to check for ANY range overlap
    const q = query(collection(db, 'slots'), where('date', '==', date));
    const snap = await getDocs(q);
    let overlapTime = null;

    snap.forEach(docSnap => {
      const d = docSnap.data();
      if (d.booked) {
        const s = timeToMins(d.time);
        const e = s + (d.duration || 15);
        // Overlap formula: (start1 < end2) && (start2 < end1)
        if (startMins < e && s < endMins) {
          overlapTime = d.time;
        }
      }
    });

    if (overlapTime) {
      return showModalError(`Mismatch! Overlaps with an existing booking at ${formatTime(overlapTime)}.`);
    }

    // 2. Use a transaction for final atomic write
    await runTransaction(db, async (transaction) => {
      // Re-verify specific slot keys haven't been taken in the last second
      const slotRefs = windowSlots.map(t => doc(db, 'slots', `${date}_${t}`));
      const slotSnaps = await Promise.all(slotRefs.map(ref => transaction.get(ref)));

      slotSnaps.forEach((snap, idx) => {
        if (snap.exists() && snap.data().booked) {
          throw new Error(`SLOT_TAKEN:${windowSlots[idx]}`);
        }
      });

      // Block the slots
      slotRefs.forEach((ref, i) => {
        transaction.set(ref, {
          date,
          time: windowSlots[i],
          duration: pkgData.duration,
          package: pkgData.name,
          booked: true
        });
      });

      // Create the booking
      const bookingRef = doc(db, 'bookings', bookingId);
      transaction.set(bookingRef, {
        bookingId,
        name,
        phone,
        email: '',
        package: pkgData.name,
        date,
        time,
        timeEnd,
        windowSlots,
        riders,
        pricePerRider: pkgData.price,
        total,
        paymentMethod: payment,
        walkin: true,
        status: 'confirmed',
        createdAt: new Date().toISOString()
      });
    });

    closeWalkinModal();
    $('modal-submit').disabled = false;
    $('modal-submit').innerHTML = '<i class="fa-solid fa-plus"></i> Confirm Walk-in';

  } catch (e) {
    console.error(e);
    if (e.message.startsWith('SLOT_TAKEN:')) {
      const busyTime = formatTime(e.message.split(':')[1]);
      showModalError(`Mismatch! The slot at ${busyTime} is already booked.`);
    } else {
      showModalError('Something went wrong. Please try again.');
    }
    $('modal-submit').disabled = false;
    $('modal-submit').innerHTML = '<i class="fa-solid fa-plus"></i> Confirm Walk-in';
  }
});

function showModalError(msg) {
  $('modal-error-msg').textContent = msg;
  $('modal-error').classList.remove('hidden');
}

// ── BLOCK TIME MODAL ─────────────────────────

$('add-block-btn').addEventListener('click', openBlockModal);
$('block-modal-close').addEventListener('click', closeBlockModal);
$('block-modal-cancel').addEventListener('click', closeBlockModal);

// Close on overlay click
$('block-modal').addEventListener('click', e => {
  if (e.target === $('block-modal')) closeBlockModal();
});

// All-day toggle behaviour
$('block-allday').addEventListener('change', () => {
  const isAllDay = $('block-allday').checked;
  $('block-time-range').classList.toggle('hidden', isAllDay);
});

// Populate time dropdowns (every 15 min from 10:00 to 22:00)
function populateBlockTimePickers() {
  const startSel = $('block-start-time');
  const endSel = $('block-end-time');
  startSel.innerHTML = '';
  endSel.innerHTML = '';

  for (let mins = OPEN_TIME; mins <= CLOSE_TIME; mins += 15) {
    const val = minsToTime(mins);
    const label = formatTime(val);

    const optStart = document.createElement('option');
    optStart.value = val;
    optStart.textContent = label;
    startSel.appendChild(optStart);

    const optEnd = document.createElement('option');
    optEnd.value = val;
    optEnd.textContent = label;
    endSel.appendChild(optEnd);
  }

  // Default: start = 10:00, end = 22:00
  startSel.value = '10:00';
  endSel.value = '22:00';
}

function openBlockModal() {
  populateBlockTimePickers();
  $('block-date').value = todayStr();
  $('block-date').min = todayStr();
  $('block-allday').checked = false;
  $('block-time-range').classList.remove('hidden');
  $('block-reason').value = '';
  $('block-modal-error').classList.add('hidden');
  $('block-modal').classList.remove('hidden');
  $('block-date').focus();
}

function closeBlockModal() {
  $('block-modal').classList.add('hidden');
}

$('block-modal-submit').addEventListener('click', async () => {
  const date = $('block-date').value;
  const allDay = $('block-allday').checked;
  const startTime = $('block-start-time').value;
  const endTime = $('block-end-time').value;
  const reason = $('block-reason').value.trim();

  if (!date) return showBlockModalError('Please select a date.');
  if (!allDay) {
    if (!startTime || !endTime) return showBlockModalError('Please select start and end times.');
    if (timeToMins(endTime) <= timeToMins(startTime)) {
      return showBlockModalError('End time must be after start time.');
    }
  }

  const submitBtn = $('block-modal-submit');
  submitBtn.disabled = true;
  submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving...';

  try {
    const blockData = {
      date,
      allDay,
      startTime: allDay ? '10:00' : startTime,
      endTime: allDay ? '22:00' : endTime,
      reason: reason || 'Blocked',
      createdAt: new Date().toISOString()
    };

    await addDoc(collection(db, 'blocks'), blockData);

    closeBlockModal();
    await loadBlocks();

  } catch (e) {
    console.error(e);
    showBlockModalError('Something went wrong. Please try again.');
  }

  submitBtn.disabled = false;
  submitBtn.innerHTML = '<i class="fa-solid fa-ban"></i> Confirm Block';
});

function showBlockModalError(msg) {
  $('block-modal-error-msg').textContent = msg;
  $('block-modal-error').classList.remove('hidden');
}

// ── LOAD & RENDER BLOCKS ─────────────────────

async function loadBlocks(silent = false) {
  const list = $('blocks-list');
  const empty = $('blocks-empty');
  const loading = $('blocks-loading');

  list.innerHTML = '';
  empty.classList.add('hidden');
  if (!silent) loading.style.display = 'flex';

  try {
    const snap = await getDocs(collection(db, 'blocks'));
    const blocks = [];
    snap.forEach(d => blocks.push({ id: d.id, ...d.data() }));

    // Sort by date ascending
    blocks.sort((a, b) => a.date.localeCompare(b.date));

    loading.style.display = 'none';

    if (blocks.length === 0) {
      empty.classList.remove('hidden');
    } else {
      blocks.forEach(b => list.appendChild(createBlockCard(b)));
    }

  } catch (e) {
    console.error(e);
    loading.style.display = 'none';
    list.innerHTML = '<p style="color:var(--gray); font-family:Rajdhani,sans-serif; padding:20px 0;">Error loading blocks.</p>';
  }
}

function createBlockCard(b) {
  const card = document.createElement('div');
  card.className = 'block-card';
  card.dataset.id = b.id;

  const timeLabel = b.allDay
    ? 'All Day'
    : `${formatTime(b.startTime)} – ${formatTime(b.endTime)}`;

  const isPast = b.date < todayStr();

  card.innerHTML = `
    <div class="block-card-left">
      <div class="block-card-date">${formatDate(b.date)}${isPast ? ' <span class="block-past-tag">Past</span>' : ''}</div>
      <div class="block-card-time"><i class="fa-solid fa-clock"></i> ${timeLabel}</div>
      <div class="block-card-reason"><i class="fa-solid fa-tag"></i> ${escapeHtml(b.reason)}</div>
    </div>
    <button class="action-btn btn-delete-block" data-id="${escapeHtml(b.id)}" aria-label="Delete block">
      <i class="fa-solid fa-trash"></i> Delete
    </button>
  `;

  card.querySelector('.btn-delete-block').addEventListener('click', () => deleteBlock(b.id, card));

  return card;
}

async function deleteBlock(blockId, card) {
  const btn = card.querySelector('.btn-delete-block');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

  try {
    await deleteDoc(doc(db, 'blocks', blockId));
    card.style.opacity = '0';
    card.style.transition = 'opacity 0.3s';
    setTimeout(() => {
      card.remove();
      // Show empty state if no more blocks
      if ($('blocks-list').children.length === 0) {
        $('blocks-empty').classList.remove('hidden');
      }
    }, 300);
  } catch (e) {
    console.error(e);
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-trash"></i> Delete';
  }
}

// ── HELPERS ──────────────────────────────────

function formatDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatTime(time) {
  if (!time) return '—';
  const [h, m] = time.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${h12}:${m.toString().padStart(2, '0')} ${suffix}`;
}

function timeToMins(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function minsToTime(mins) {
  const h = Math.floor(mins / 60).toString().padStart(2, '0');
  const m = (mins % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}