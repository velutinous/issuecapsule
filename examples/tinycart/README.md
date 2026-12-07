# TinyCart (synthetic demo)

A deliberately broken shop page used to demonstrate IssueCapsule. Nothing here is a real
product, customer or credential.

**The bug:** applying the coupon `SAVE10` shows `Total: £NaN` instead of `£45.00`.
`/api/coupons` returns the discount as the string `"10%"`, and `public/app.js` divides
it by 100.

Extra noise, on purpose:

- `/api/recommendations` always answers 503, so the console has an unrelated error.
- Requests carry a fake bearer token and session cookie, and the coupon request body
  contains a test card number, so you can see what IssueCapsule withholds.
- `.env` holds a fake token. It is never packed, and its value is redacted from evidence.
- `public/help.html`, `public/style.css` and this README are not needed to reproduce the
  bug, so `issuecapsule minimise` can drop them.

See [../../docs/DEMO.md](../../docs/DEMO.md) for the full walkthrough.
