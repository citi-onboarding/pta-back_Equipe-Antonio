---
title: ADR-0002
status: accepted
date: 2026-11-25
owners: []
tags: [authentication, security, rate-limiting]
supersedes: null
superseded_by: null
---

# 0002: Sign-in throttling strategy

## Context

Review of S1-01 required protection against repeated sign-in attempts. The API
runs on Vercel, where requests from one client can reach different serverless
instances, so per-instance memory cannot enforce a shared limit. Attempts can
target one account from many addresses or many accounts from one address. The
client address is only meaningful when the server knows how many proxies sit in
front of it. Throttling state must not become a store of email addresses or IP
addresses.

## Decision

Throttle sign-in in PostgreSQL with two independent counters in a
`login_attempts` table: five counted attempts per normalized email and twenty
per client address in a fifteen-minute window. Keys are
`email:<sha256(normalized email)>` and `address:<sha256(client address)>`.

Both attempts are reserved in one transaction with atomic
`INSERT … ON CONFLICT … DO UPDATE … RETURNING` operations before password
verification. An attempt above either limit returns `429` Problem Details with
`Retry-After` and skips password verification. Password verification and the
recording of a successful sign-in happen outside that transaction, so the
counter row lock is not held during scrypt. A successful sign-in is recorded in
a second short transaction that processes the email key before the address key,
the same order as the reservation. A successful sign-in clears the
email count and decrements the address count. When the address count reaches
zero, its window is discarded. Later sign-in attempts purge expired windows.
Warnings record only which limit applied.

The client address comes from Express `trust proxy`, configured by
`TRUST_PROXY_HOPS`. In development and test it defaults to `0`, so forwarding
headers are ignored for direct connections. In production, startup fails when it
is absent or empty, so the deployment must declare it: `1` on Vercel and `0` for
a direct connection such as a local container. The container image does not set
it. A silent production default of `0` would make every Vercel client share the
proxy address and its counter.

The table is added in its own additive migration. Future changes must keep the
counters shared across instances and keep raw emails and addresses out of the
table and logs.

## Consequences

### Positive

- Limits hold across serverless instances without a new service.
- Separate keys limit attempts against one account from many addresses and
  attempts against many accounts from one address.
- Unknown and known emails are throttled identically, so the limit does not
  reveal which accounts exist.
- A direct client cannot choose its own address through `X-Forwarded-For`.

### Negative

- Every sign-in attempt adds two counter writes to PostgreSQL.
- An attacker can lock an account for up to fifteen minutes by failing on
  purpose. Rejected attempts do not extend the window.
- Users behind one NAT share the address counter. Successful sign-ins do not
  consume that allowance.
- SHA-256 digests of IPv4 addresses can be reversed by enumeration. Expired rows
  are purged on later attempts. Keyed HMAC digests remain a possible future
  change.
- Deployments behind a different proxy chain must set `TRUST_PROXY_HOPS`
  correctly, or every client shares one address counter. A missing value fails
  production startup, but a wrong value is still accepted.
- An attempt is counted even when the request fails after the reservation
  commits, because the reservation and the password check are no longer atomic.

## Alternatives considered

### In-memory counter

Each serverless instance would keep its own count, so a client could exceed the
limit by reaching several instances.

### Redis or Upstash

A shared store with expiry would fit the problem but add a provider, credentials,
and a failure mode that the expected traffic does not justify.

### Combined email-and-address key

One counter per pair would not limit attempts distributed across addresses
against one account.

### Trusting forwarding headers unconditionally

A direct client could rotate `X-Forwarded-For` values to bypass the address
limit.

## References

- [OpenSpec design](../../openspec/changes/archive/2026-11-30-add-user-authentication/design.md)
- [Change summary](../changes/add-user-authentication.md)
- [ADR-0001: Session strategy](0001-session-strategy.md)
- [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-forwarded-for)
