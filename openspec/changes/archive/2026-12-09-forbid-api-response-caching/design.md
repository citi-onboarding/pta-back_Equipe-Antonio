## Context

`createApp` mounts the sign-in and scheduler routes before the session middleware. The manual synchronization run called by an administrator signs the session in inside its own route.

## Goals / Non-Goals

**Goals:** no API response can be stored by a cache, including those of future routes.

**Non-Goals:** cache rules for routes outside `/api/v1`.

## Decisions

- **One mount on `/api/v1`, before any route.** The task words it as "on sign-in and after the session middleware", which would leave the administrator's synchronization run without the header. The single mount also covers refusals made by the rate limiter, the body reader and the session middleware.
- **Rejected: one middleware per router.** A new route could forget it.

## Risks / Trade-offs

- [A route sets its own `Cache-Control` and undoes the rule] → the requirement forbids it; no route does today.
