## Purpose

Lets the business create percentage discount coupons and apply them to an amount
in cents, while making sure an expired or exhausted coupon never grants a discount.

## ADDED Requirements

### Requirement: Coupon creation

The service SHALL create a coupon from a `code`, an integer `percentage`, an
`expiresAt` instant, and a `maxUses` limit, and SHALL respond with status `201`
and the stored coupon. The code MUST be 3 to 32 characters long, MUST contain
only letters, digits, and hyphens, and MUST be stored in uppercase. The
percentage MUST be an integer from 1 to 100. `expiresAt` MUST be an ISO 8601
date-time with an offset and MUST be later than the current instant. `maxUses`
MUST be an integer greater than or equal to 1. A new coupon MUST start with
`usedCount` 0, and every coupon response MUST include `code`, `percentage`,
`expiresAt`, `maxUses`, `usedCount`, and `remainingUses` (`maxUses − usedCount`).

#### Scenario: Valid coupon is created

- **WHEN** a client sends `POST /coupons` with code `welcome10`, percentage `10`, an `expiresAt` in the future, and `maxUses` `5`
- **THEN** the service responds with status `201` and a coupon with code `WELCOME10`, percentage `10`, `maxUses` `5`, `usedCount` `0`, and `remainingUses` `5`

#### Scenario: Percentage is out of range or not an integer

- **WHEN** a client sends `POST /coupons` with percentage `0`, `101`, or `10.5`
- **THEN** the service responds with status `400` and a validation Problem Details, and no coupon is created

#### Scenario: Usage limit is below one

- **WHEN** a client sends `POST /coupons` with `maxUses` `0`
- **THEN** the service responds with status `400` and a validation Problem Details

#### Scenario: Expiration is not in the future

- **WHEN** a client sends `POST /coupons` with an `expiresAt` earlier than or equal to the current instant
- **THEN** the service responds with status `400` and a validation Problem Details

#### Scenario: Code has an invalid format

- **WHEN** a client sends `POST /coupons` with a code of 2 characters, 33 characters, or containing a space
- **THEN** the service responds with status `400` and a validation Problem Details

#### Scenario: Required field is missing

- **WHEN** a client sends `POST /coupons` without `code`, `percentage`, `expiresAt`, or `maxUses`
- **THEN** the service responds with status `400` and a validation Problem Details

### Requirement: Case-insensitive unique coupon code

The service MUST treat coupon codes as case-insensitive, and SHALL reject the
creation of a coupon whose uppercase code already exists, responding with status
`409` and a Problem Details whose `type` ends in `/problems/coupon-code-conflict`.

#### Scenario: Duplicate code with different casing

- **GIVEN** a coupon with code `WELCOME10` exists
- **WHEN** a client sends `POST /coupons` with code `Welcome10`
- **THEN** the service responds with status `409` and a Problem Details of type `coupon-code-conflict`, and the existing coupon is unchanged

### Requirement: Coupon retrieval

The service SHALL return a coupon by code, regardless of the code's casing, with
status `200`. It SHALL respond with status `404` and a Problem Details whose
`type` ends in `/problems/coupon-not-found` when no coupon has that code.

#### Scenario: Existing coupon is read with lowercase code

- **GIVEN** a coupon with code `WELCOME10` and `usedCount` `2` of `maxUses` `5` exists
- **WHEN** a client sends `GET /coupons/welcome10`
- **THEN** the service responds with status `200`, code `WELCOME10`, `usedCount` `2`, and `remainingUses` `3`

#### Scenario: Unknown coupon is read

- **WHEN** a client sends `GET /coupons/NOPE` and no coupon `NOPE` exists
- **THEN** the service responds with status `404` and a Problem Details of type `coupon-not-found`

### Requirement: Coupon redemption

The service SHALL apply a valid coupon to an `amountInCents` sent to
`POST /coupons/{code}/redemptions`, consume exactly one use, and respond with
status `200`, `code`, `percentage`, `amountInCents`, `discountInCents`,
`finalAmountInCents`, and `remainingUses`. `amountInCents` MUST be an integer
greater than or equal to 1. `discountInCents` MUST equal
`floor(amountInCents × percentage / 100)`, and `finalAmountInCents` MUST equal
`amountInCents − discountInCents`. The code lookup MUST be case-insensitive.

#### Scenario: Discount is rounded down to the cent

- **GIVEN** a valid coupon `WELCOME10` with percentage `10` and `remainingUses` `5`
- **WHEN** a client sends `POST /coupons/welcome10/redemptions` with `amountInCents` `1999`
- **THEN** the service responds with status `200`, `discountInCents` `199`, `finalAmountInCents` `1800`, and `remainingUses` `4`

#### Scenario: Full discount

- **GIVEN** a valid coupon with percentage `100`
- **WHEN** a client redeems it with `amountInCents` `500`
- **THEN** the service responds with status `200`, `discountInCents` `500`, and `finalAmountInCents` `0`

#### Scenario: Amount is invalid

- **GIVEN** a valid coupon
- **WHEN** a client redeems it with `amountInCents` `0`, `-1`, or `10.5`
- **THEN** the service responds with status `400` and a validation Problem Details, and the coupon's `usedCount` is unchanged

#### Scenario: Unknown coupon is redeemed

- **WHEN** a client sends `POST /coupons/NOPE/redemptions` and no coupon `NOPE` exists
- **THEN** the service responds with status `404` and a Problem Details of type `coupon-not-found`

### Requirement: Expired coupons cannot be redeemed

The service MUST reject a redemption when the current instant is greater than or
equal to the coupon's `expiresAt`. It SHALL respond with status `422` and a
Problem Details whose `type` ends in `/problems/coupon-expired`, and it MUST NOT
consume a use. When a coupon is both expired and exhausted, expiration MUST take
precedence.

#### Scenario: Expired coupon

- **GIVEN** a coupon whose `expiresAt` is earlier than the current instant
- **WHEN** a client redeems it
- **THEN** the service responds with status `422` and a Problem Details of type `coupon-expired`, and `usedCount` is unchanged

#### Scenario: Coupon expires at the exact current instant

- **GIVEN** a coupon whose `expiresAt` equals the current instant
- **WHEN** a client redeems it
- **THEN** the service responds with status `422` and a Problem Details of type `coupon-expired`

#### Scenario: Coupon is both expired and exhausted

- **GIVEN** a coupon whose `expiresAt` has passed and whose `usedCount` equals `maxUses`
- **WHEN** a client redeems it
- **THEN** the service responds with status `422` and a Problem Details of type `coupon-expired`

### Requirement: Exhausted coupons cannot be redeemed

The service MUST reject a redemption of an unexpired coupon whose `usedCount`
equals `maxUses`, responding with status `422` and a Problem Details whose
`type` ends in `/problems/coupon-exhausted`. Concurrent redemptions MUST never
make `usedCount` exceed `maxUses`.

#### Scenario: Exhausted coupon

- **GIVEN** an unexpired coupon with `usedCount` equal to `maxUses`
- **WHEN** a client redeems it
- **THEN** the service responds with status `422` and a Problem Details of type `coupon-exhausted`, and `usedCount` is unchanged

#### Scenario: Concurrent redemptions compete for the last use

- **GIVEN** an unexpired coupon with `remainingUses` `1`
- **WHEN** two clients redeem it concurrently
- **THEN** exactly one responds with status `200`, the other responds with status `422` and a Problem Details of type `coupon-exhausted`, and the coupon's `usedCount` equals `maxUses`
