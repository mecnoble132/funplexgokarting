# funplexgokarting

## Staff sign-in and database rules

Do these once, in this order. Steps 1–3 must be done **before** this code reaches `main`, or nobody can open the admin page.

1. Firebase console → Authentication → Sign-in method: turn on **Email/Password**.
2. Authentication → Users: add one user per staff member. Use new passwords, not the old admin password (it is still in the git history).
3. Firestore: create a document `staff/<that user's UID>` with a string field `role` set to `staff` or `manager`.
4. Merge to `main` (this publishes the website).
5. Straight away, publish `firestore.rules` (Firestore → Rules). Save a copy of the current rules first. The old rules may block the new staff sign-in.
6. Sign in on `admin.html`, make one test booking on the live site and one walk-in.

Rules tests are in `tests/` (needs Node and Java):

```
cd tests
npm install
npm test
```

## Loyalty points

Points are switched off (`LOYALTY_ENABLED = false` in `js/points.js`). Before switching them on:

1. Firebase console → Authentication → Sign-in method: turn on **Google**.
2. Authentication → Settings → Authorised domains: add the live website's domain.
3. Check that `firestore.rules` is published (see above).
4. Give at least one person the `manager` role in `staff/<UID>`, so mistakes can be corrected.
5. Set `LOYALTY_ENABLED = true` and publish the website.

The ₹399 ride earns 50 points and every other ride 100, once per paid booking. 500 points give 5 extra laps to one rider. The numbers are in `js/points.js`.

Customers see their balance and history on `points.html`, and can put points on a booking there until staff tap **Arrived**. A QR code to that page at the counter helps.

At the venue: **Arrived** (if the card says **Give free laps**, add them to this ride), then **Take Payment** after the ride. **Cancel Booking** frees the time slot. A paid booking cannot be edited; a manager corrects points with **Adjust Points**.
