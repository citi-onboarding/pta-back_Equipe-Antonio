## Context

The API has only infrastructure today: health, OpenAPI, Problem Details, and
request validation (`src/shared/http/*`). There is no domain module, no Prisma
model (`prisma/schema.prisma` declares only the generator and datasource), and no
migration. This change adds the first business module and the first migration.
See `proposal.md` for motivation and `specs/discount-coupons/spec.md` for the
required behavior.

## Goals / Non-Goals

**Goals:**

- Follow the module anatomy in `docs/architecture.md`: schemas → router →
  service → repository, wired from `src/app`.
- Make every spec scenario testable at the lowest useful layer. Domain rules get
  fast unit tests against an in-memory repository and an injected clock. The
  persistence and concurrency guarantees get integration tests against real
  PostgreSQL.
- Make redemption atomic with respect to the usage limit.

**Non-Goals:**

- A generic clock or money abstraction in `src/shared` for other modules to
  reuse. Both stay local to the coupons module until a second consumer appears.
- Redemption history (a per-use table).

## Decisions

### D1 — Module layout and dependency injection

`src/modules/coupons/` contains:

- `coupon.schemas.ts`: Zod request and response schemas plus OpenAPI registration.
- `coupon.errors.ts`: the domain errors (not found, conflict, expired, exhausted).
- `coupon.repository.ts`: the `CouponRepository` interface and its Prisma
  implementation.
- `in-memory-coupon.repository.ts`: the test double for unit tests.
- `coupon.service.ts`: the use cases `createCoupon`, `getCoupon`, and
  `redeemCoupon`.
- `coupon.router.ts`: the Express router factory.

`createApp` builds a `PrismaCouponRepository` from the injected `database`, a
`CouponService(repository, clock)`, and mounts the router. The service receives
`CouponRepository` and `Clock = () => Date` as constructor parameters, never
Prisma.

_Alternative rejected:_ putting Prisma calls directly in the service. It violates
the injection rule in `AGENTS.md` and makes the expiration rules slow to test.

### D2 — Domain errors mapped to Problem Details at the boundary

The service throws domain errors that extend `HttpProblem`, with the status
(404/409/422) and a `type` of `https://node-boilerplate.dev/problems/<slug>`,
which keeps the base of the existing validation-error type. The shared
`problemHandler` serializes them unchanged, so no new error middleware is needed.

_Alternative rejected:_ plain domain errors plus a mapping table in the router.
It adds a layer with no benefit, because `HttpProblem` already carries status
and type.

### D3 — Atomic redemption through a conditional update

Redemption consumes a use with one conditional statement:

```
UPDATE coupon SET used_count = used_count + 1
WHERE code = $code AND expires_at > $now AND used_count < max_uses
RETURNING *
```

Prisma's `updateMany` with `{ usedCount: { increment: 1 } }` and the same
`where` clause expresses this. If exactly one row changed, the redemption
succeeded. If zero rows changed, the service reads the coupon to decide which
error to return: not found, then expired, then exhausted. That order makes
expiration take precedence. The `now` value comes from the injected clock, not
from the database's `now()`, so unit and integration tests share the same time
source.

A `CHECK (used_count <= max_uses)` constraint in the migration is a second
safeguard.

_Alternatives rejected:_

- Read, check, then update in application code. Two concurrent requests can both
  read `remainingUses = 1` and both succeed.
- `SELECT ... FOR UPDATE` inside an interactive transaction. It is correct but
  holds a lock across a round-trip, needs a transaction, and is heavier on
  serverless connections (Vercel and Supabase). The conditional update gives the
  same guarantee in a single statement.
- `SERIALIZABLE` isolation with retries. It adds retry logic for no gain here.

### D4 — Data model

```prisma
model Coupon {
  id         String   @id @default(uuid()) @db.Uuid
  code       String   @unique              // stored uppercase
  percentage Int                           // CHECK 1..100
  expiresAt  DateTime @map("expires_at") @db.Timestamptz(3)
  maxUses    Int      @map("max_uses")      // CHECK >= 1
  usedCount  Int      @default(0) @map("used_count") // CHECK 0..max_uses
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  @@map("coupon")
}
```

Uniqueness is case-insensitive because normalization happens before both
writing and reading. Every code in the table is uppercase, so a plain unique
index is enough, and `citext` or a functional index is unnecessary. The `CHECK`
constraints are added by hand to the generated migration SQL, which is still
additive. The migration only creates the table.

_Alternative rejected:_ `citext`. It needs a PostgreSQL extension and buys
nothing once inputs are normalized.

### D5 — Duplicate detection

Creation inserts the coupon and maps Prisma's unique-violation error (`P2002`) to
`coupon-code-conflict`. A pre-check with `findUnique` is not used, because it
races with concurrent inserts.

### D6 — Discount arithmetic

`discountInCents = Math.floor(amountInCents * percentage / 100)` in integers.
Inputs are bounded by Zod: `percentage` ≤ 100 and `amountInCents` is a safe
integer, so the product stays inside `Number.MAX_SAFE_INTEGER` for any realistic
amount. `amountInCents` is capped at `Number.MAX_SAFE_INTEGER / 100`. The service
computes the values, and the repository only persists the use.

### D7 — `expiresAt` validated against the clock

Zod checks the format with `z.iso.datetime({ offset: true })`. The service checks
"must be in the future" against the injected clock and throws a 400 error with
the same validation Problem Details shape, so both paths look identical to
clients. Doing this in the service keeps the check deterministic in tests, where
a schema refinement that calls `new Date()` would not be.

## Risks / Trade-offs

- [Unauthenticated endpoints let anyone create or burn coupons] → Accepted only
  as a workshop scope. Recorded as a non-goal and must be revisited before
  production.
- [Different 404 and 422 responses reveal which codes exist] → The global rate
  limiter caps guessing at 100 requests per minute per IP. A generic error was
  rejected because the client asked to tell expired and exhausted apart.
- [A redemption that fails after the use was consumed, for example a response
  serialization error, leaves the use consumed] → Responses are built from
  validated, in-memory values after the update, so the window is negligible.
  There is no undo endpoint (non-goal).
- [A clock difference between app instances and the database] → Expiration uses
  the application clock in both the check and the conditional update, so a single
  request is consistent. Instances differing by seconds near `expiresAt` are acceptable.
- [Manual `CHECK` constraints are invisible to the Prisma schema] → They are
  documented in the migration and covered by integration tests.

## Migration Plan

1. Add the `Coupon` model and generate one additive migration, `add_coupon`, with
   the `CHECK` constraints appended.
2. Deploy runs `prisma migrate deploy`. There are no existing tables to change.
3. Rollback: redeploy the previous build. The unused `coupon` table is harmless.
   Never edit the applied migration; a corrective migration would drop the table
   if that is ever needed.

## Open Questions

None. Every product decision was resolved in the task specification.
