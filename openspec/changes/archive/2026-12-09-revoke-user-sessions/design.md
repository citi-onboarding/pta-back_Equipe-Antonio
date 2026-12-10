## Context

Sessions are rows in `sessions`, keyed by the token digest. Operator scripts follow `scripts/<name>.ts` calling a command in `src/app` with a module repository.

## Goals / Non-Goals

**Goals:** end every session of one person with one local command.

**Non-Goals:** a route, a screen, or disabling the account.

## Decisions

- **Same shape as `churn:import`:** the command in `src/app` receives the repository and a `write` function, so its rules are tested without a process or a database.
- **Unknown email is a failure,** so a typing mistake during an incident does not look like success.
- **The email is matched as sign-in matches it,** in lower case.

## Risks / Trade-offs

- [The person signs in again right after] → the password still works; removing the account is a separate step.
- [The command runs against the wrong database] → it uses `DATABASE_URL`, as every operator script does.
