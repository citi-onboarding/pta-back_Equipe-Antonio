## Why

The client wants percentage discount coupons that can be applied to an amount
while respecting an expiration instant and a usage limit. There is no coupon
support today, and an expired or exhausted coupon must never grant a discount.
This change is a workshop exercise delivered as a standalone capability, before
any order flow exists.

## What Changes

- New `POST /coupons` to create a coupon with a code, an integer percentage
  (1–100), an expiration instant, and a global usage limit.
- New `GET /coupons/{code}` to read a coupon, including its remaining uses.
- New `POST /coupons/{code}/redemptions` to apply a coupon to an amount in
  cents. It returns the original amount, the discount (rounded down to the cent),
  and the final amount, and it consumes one use.
- Coupon codes are case-insensitive and stored in uppercase.
- Expired, exhausted, and unknown coupons are rejected with distinct RFC 9457
  Problem Details types. Expiration takes precedence over exhaustion.
- Consuming a use is atomic. Concurrent redemptions never exceed the usage limit,
  and a rejected redemption never consumes a use.
- New coupon table, added through an additive migration.

### Non-goals

- Authentication and roles. No auth exists yet, so the endpoints are unauthenticated.
- Integration with orders, the ERP, or credit checks.
- Updating, deactivating, deleting, or listing coupons.
- Per-customer limits, redemption history, or reverting a redemption.
- Fixed-amount coupons, stacking coupons, or a minimum order amount.
- Coupon-specific rate limiting beyond the existing global limiter.

## Capabilities

### New Capabilities

- `discount-coupons`: create and read percentage coupons, and redeem them against
  an amount in cents while enforcing expiration and the usage limit.

### Modified Capabilities

None.

## Impact

- **API**: three new endpoints under `/coupons`. The generated `openapi.json` is
  updated from the same Zod schemas. Existing endpoints are unchanged.
- **Database**: a new `Coupon` model with a unique uppercase `code`, and one
  additive migration. No existing tables are changed.
- **Code**: a new `src/modules/coupons` module and route registration in
  `src/app/create-app.ts`. The module reuses the shared validation, Problem
  Details, and OpenAPI helpers.
- **Security**: the endpoints are unauthenticated, which is acceptable only for
  this workshop and must be revisited before production. Distinct 404 and 422
  responses reveal whether a code exists. The global rate limiter is the only
  protection against guessing codes. Logs must not include request bodies.
- **Observability**: the existing request logging (id, method, url, status) is
  enough. No new metrics.
- **Business**: amounts are in integer cents (RN-13). The discount is rounded
  down, so rounding never favors the customer beyond the stated percentage.
- **Documentation**: the change summary goes in `docs/changes/add-discount-coupons.md`.
  An ADR will be evaluated for the atomic redemption strategy.
- **Dependencies**: none added.
