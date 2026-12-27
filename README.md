# funplexgokarting

## Staff sign-in and database rules

Do these once, in this order. Steps 1–3 must be done **before** this code reaches `main`, or nobody can open the admin page.

1. Firebase console → Authentication → Sign-in method: turn on **Email/Password**.
2. Authentication → Users: add one user per staff member. Use new passwords, not the old admin password (it is still in the git history).
3. Firestore: create a document `staff/<that user's UID>` with a string field `role` set to `staff` or `manager`.
4. Publish `firestore.rules` (Firestore → Rules). Save a copy of the current rules first.
5. Straight away, merge to `main` (this publishes the website).
6. Sign in on `admin.html`, make one test booking on the live site and one walk-in.

Rules tests are in `tests/` (needs Node and Java):

```
cd tests
npm install
npm test
```

## Loyalty points

Points are switched on (`LOYALTY_ENABLED = true` in `js/points.js`). Before this reaches `main`:

1. Firebase console → Authentication → Sign-in method: turn on **Google**.
2. Authentication → Settings → Authorised domains: add `funplex.in` and `www.funplex.in`.
3. Publish the current `firestore.rules` (Firestore → Rules).
4. Give at least one person the `manager` role in `staff/<UID>`, so mistakes can be corrected.
5. Merge to `main` to publish the website. To switch points off again, set `LOYALTY_ENABLED = false`.

**Publish `firestore.rules` before the website** whenever it changes. The rules hold their own copy of the price list: after changing a price or package in `js/booking.js` and `js/admin.js`, change it in `firestore.rules` too and publish, or payments from signed-in customers are refused.

The ₹399 ride earns 50 points and every other ride 100, once per paid booking. 500 points give 5 extra laps to one rider. The numbers are in `js/points.js`.

Customers see their balance and history on `points.html`, and can put points on a booking there until staff tap **Arrived**. A QR code to that page at the counter helps.

At the venue: **Arrived** (if the card then says **Give free laps**, add them to this ride; the points are now set aside for it), then **Take Payment** after the ride. **Cancel Booking** frees the time slot. If points free up after a rider was marked Arrived and they have not ridden yet, tap **Undo Arrived**, then **Arrived** again. A paid booking cannot be edited; a manager corrects points with **Adjust Points**.
