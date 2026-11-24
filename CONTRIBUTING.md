# Contributing

## Package manager

This repository uses pnpm, pinned in the `packageManager` field. Run
`corepack enable` once; Corepack then resolves the exact pinned version, so
there is no global pnpm to keep in sync. The `preinstall` script refuses any
other package manager, and `pnpm-lock.yaml` is the only lockfile.

Project-level pnpm settings live in `pnpm-workspace.yaml`, not in
`package.json`. That file also carries the dependency
`overrides` block, including the esbuild security pin. Dependency build scripts are disabled by default: when an
install reports ignored build scripts, decide case by case with
`pnpm approve-builds` and leave a comment saying why each one is allowed or
denied.

## Change workflow

The steps below are also available as agent skills, which run the same flow and
read this repository's own rules instead of restating them: `citi-playbook`
routes, `citi-task-spec` bounds the demand, `openspec-propose` creates the
planning artifacts, `citi-tdd-cycle` implements, `citi-verify-scope` runs the
right gates, `citi-close-change` writes the change summary and evaluates the
ADR, `citi-review-change` reviews, `citi-prepare-pr` writes the pull request,
and `openspec-archive-change` archives. They work in Claude Code (`/name`) and
in Codex (`$name`).

The skills live in `.agents/skills/`; `.claude/skills/` mirrors them for Claude
Code. After editing one, run `pnpm skills:sync`. When regenerating the
OpenSpec skills, always pass both targets — the selection is stored in a global
profile, so omitting one produces a different tree for the next person:

```bash
pnpm exec openspec init --tools claude,codex
```

`pnpm skills:check` verifies that both agents can discover every skill; it is
part of `pnpm verify`.

Every feature, behavior change, migration, consequential refactor, or relevant
technical decision starts with an OpenSpec change. Organize specifications by
business capability, never by HTTP route, controller, or database table.

Before writing production code or automated tests:

1. Read the current specification for the affected capability.
2. Create the OpenSpec change and obtain instructions for every required artifact.
3. Complete and review the proposal, specification delta, design when applicable,
   and tasks.
4. Define observable requirements and scenarios that can be converted into tests.

If implementation exposes an ambiguity, missing edge case, or technical
constraint that changes the intended behavior, update the OpenSpec artifacts
before continuing.

Follow Red-Green-Refactor:

1. Write a failing automated test for each applicable specification scenario.
2. Implement the minimum behavior needed to make the test pass.
3. Refactor without changing behavior and rerun the relevant tests.

Do not mock the system under test. Mock or fake external dependencies only when
needed for fast, isolated tests.

## Technical documentation and decisions

Before archiving an OpenSpec change, create or update
`docs/changes/<change-id>.md` using `docs/templates/change.md`. Record the
objective, changes made, resulting behavior, impact, validations, result, and
links to the OpenSpec artifacts.

Create an ADR in `docs/adr/` using `docs/templates/adr.md` when the change
introduces a cross-cutting, hard-to-reverse, or trade-off-heavy decision. Do not
create an ADR for a local, reversible change without a relevant trade-off; state
`Not applicable` and the rationale in the change summary instead.

Do not remove mandatory template sections. Use `Not applicable` with a reason
when a section does not apply.

## Architecture

- Compose modules only in `src/app`.
- Keep business capabilities independent in `src/modules`.
- Put only domain-independent infrastructure in `src/shared`.
- Never import one module from another; coordinate them in the app layer or promote genuinely generic code.
- Use kebab-case and concrete imports; do not create barrel files.

## Contracts and database changes

- Validate request params, query, body, and external data with Zod.
- Validate serialized responses before sending them.
- Generate OpenAPI from the same schemas; do not duplicate it manually.
- Commit every production schema change as a Prisma migration.
- Never edit or delete an applied migration. Create a corrective migration.
- State compatibility, rollout, and rollback considerations in the pull request.

## Security and logging

- Do not log bodies, credentials, cookies, authorization headers, tokens, or personal data.
- Do not expose internal errors or stack traces to clients.
- Keep authentication, authorization, and external credentials product-specific.
- Review every new dependency and environment variable.

## Verification

During development, run the narrowest relevant test. Before opening a pull request, run:

```bash
pnpm format:check
pnpm verify
pnpm test:coverage
pnpm test:integration
pnpm build
```

Run `pnpm test:container` when changing runtime delivery, migrations, health checks, or Docker behavior.

## Team conventions (PTA Tech 26.2 · DistriLux · Equipe Antonio)

This repository is one of three that together form the DistriLux order portal:

| Repository                  | What it is                                                                    |
| --------------------------- | ----------------------------------------------------------------------------- |
| `pta-back_Equipe-Antonio`   | The API. The only part that talks to the ERP, the database, and the AI model. |
| `pta-web_Equipe_Antonio`    | The portal used by sellers, the sales manager, finance, and the admin.        |
| `pta-mobile-Equipe-Antonio` | The sales manager's app.                                                      |

Tasks live in DocuData (project "Portal de Pedidos - Grupo Antonio"). Each task
has an ID such as `S1-04` (sprint 1, task 4), an owner, a reviewer, and a
checklist.

### Branches

- `main` is what is deployed for DistriLux. It receives `develop` only at the
  weekly release (Thursday) and at the sprint close (Friday), through a pull
  request opened by the project manager.
- `develop` is the daily integration branch. Every branch starts from an
  up-to-date `develop` and returns to it through a pull request.
- Name branches `<type>/s<sprint>-<task>-<short-summary>`, in lowercase and
  without accents. Types: `feat` (feature), `fix` (bug fix), `chore`
  (configuration, data analysis), `docs`, and `test`. Example:
  `feat/s1-04-tela-entrar`.
- When a task touches more than one repository, use the same branch name in
  every repository it touches.

```bash
git switch develop && git pull
git switch -c feat/s1-04-tela-entrar
```

### Commits

Use Conventional Commits in English, with a subject that explains the outcome:
`feat(auth): add login route`, `test(auth): cover wrong password`,
`chore: add eas build profile`.

### Pull requests

- Base branch: `develop`.
- Title: the task ID, the DocuData title, and the repository, for example
  `S1-04 · Tela Entrar do portal (web)`.
- Body: the repository's pull request template (`/citi-prepare-pr` fills it in),
  plus the link to the sibling pull request when the task touches another
  repository.
- A pull request merges only with one approval from the reviewer named in the
  task and a green CI run. Prefer "Squash and merge".

### Workflow for code tasks

`/citi-task-spec` → `/openspec-propose` → `/citi-tdd-cycle` →
`/citi-verify-scope` → `/citi-close-change` → `/citi-review-change` →
`/citi-prepare-pr` → `/openspec-archive-change`.

If your AI tool does not run skills, open `.agents/skills/<name>/SKILL.md` and
follow it as a checklist. Data-analysis tasks do not change product behavior:
they skip OpenSpec and go straight to a reviewed pull request.

### Contract between the repositories

- The API changes first; the screens consume what is already merged. The
  contract is the API's generated `openapi.json` (Swagger at `/docs`).
- Routes live under `/api/v1/...`. The web and the app send the session token
  in the `Authorization` header.
- The web and the app never call the ERP or the AI model. Keys live only in the
  API's environment variables, never in `VITE_*` or `EXPO_PUBLIC_*` values,
  never in the repository, and never in chat groups.

### Domain names in code

| Business term (pt-BR)     | In code                                         |
| ------------------------- | ----------------------------------------------- |
| Cliente                   | `Customer` / `customers`                        |
| Produto                   | `Product` / `products`                          |
| Título (parcela)          | `Receivable` / `receivables`                    |
| Pedido                    | `Order` / `orders`                              |
| Usuário                   | `User` / `users`                                |
| Papel                     | `Role`: `SELLER`, `MANAGER`, `FINANCE`, `ADMIN` |
| Execução da sincronização | `SyncRun`                                       |

User-facing URLs and copy stay in Brazilian Portuguese (`/entrar`,
`/clientes`). Code, file names, tests, commits, OpenSpec artifacts, and pull
request bodies stay in English. Conversations and DocuData stay in Portuguese.

### Data analysis (`analysis/`)

Python scripts that profile the client's legacy spreadsheets live in
`analysis/`. The original files go in `analysis/data/`, which is ignored by Git
because they contain personal data of the client's contacts (PRD §7.5). Reports
go in `analysis/reports/`. See `analysis/README.md`.
