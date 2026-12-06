## Context

- `sales-dashboard.service.ts` holds two constants, `ERP_RECEIVABLES_START` (2026-10-01) and `EARLIEST_WEEK_START` (2026-10-12), and refuses as `not_covered` any week whose previous week starts before 2026-10-01 (S1-16, Antonio's decision of 2026-11-29 to revisit when the history arrived).
- `sales-dashboard.repository.ts` sums `receivables` joined to `customers` by `erp_code` in one grouped query.
- S2-10 created `history_receivables` (migration `20261202000000_add_legacy_history`):
  - natural key `number`, the same numbering as the ERP title number (PRD §7.4: October titles appear in both sources with the same number);
  - `customer_code` is an ERP-confirmed code, a plain value without a foreign key;
  - the check `history_receivables_cutoff_check` keeps `issued_on < 2026-10-01`;
  - quarantined and pending rows are never stored.
- The `legacy-history-load` spec already promises consumers that, across 2026-10-01, the history contributes only earlier dates and the ERP only later ones, each title number at most once.
- Kaio's decisions of 2026-12-05 for this task (the review of 2026-12-06 reverts D1 and D2 when no spreadsheet receivable is loaded; see decision 3):
  - D1: refuse only a week that ends before the first loaded receivable;
  - D2: without spreadsheet history, coverage starts on 2026-10-01;
  - D3: spreadsheet receivables follow the customer's current seller, as ERP receivables do.

## Goals / Non-Goals

**Goals:**

- Weekly revenue from both sources under RN-17, each title once.
- A coverage start read from the data at request time, so a history load moves it without a deploy.
- The same response schema and `reason` values, so the web only replaces its fixed date with the `reason`.

**Non-Goals:**

- Monthly revenue (F15), the overdue list, credit availability, the history load itself.
- A migration or index. The history table has a few thousand rows; the cost is measured in the integration tests, not assumed.

## Decisions

### 1. One revenue query over both sources, cut at 2026-10-01

The repository unions two sources before the existing join and grouping:

- ERP receivables with `issued_on >= 2026-10-01`;
- spreadsheet receivables with `issued_on < 2026-10-01`, except those whose `number` and `customer_code` equal the `erp_number` and `customer_code` of an ERP receivable issued on or after 2026-10-01. Matching the customer too (review of 2026-12-06) keeps a number reused for another customer from hiding a different title.

The union then joins `customers` and groups by current seller and state exactly as today, so the totals keep matching their breakdowns and orphans stay out.

The exclusion only looks at ERP titles inside the ERP period. An ERP row issued before 2026-10-01 should not exist (the ERP lists titles from that date), and if it did, it would neither count nor hide its spreadsheet copy. Each title number therefore counts at most once, and the ERP wins inside its period (RN-09).

The cut date is the service's `ERP_RECEIVABLES_START`, imported by the repository of the same module, so one name holds RN-17's date.

Alternatives considered:

- Two queries summed in the service. Rejected: the deduplication by number would move into TypeScript over full row lists, and the totals could disagree with the grouped breakdowns.
- Relying on the cutoff check alone, without the number exclusion. Rejected: the card asks that the same title is never counted twice even if both sources hold it, and the check says nothing about the ERP side.
- A database view. Rejected: it needs a migration, and S2-10's migration policy keeps the history schema to its own `CREATE TABLE` statements.

### 2. Coverage start read on each request

A second repository read returns the earliest `issued_on` of `history_receivables`, or nothing when the table is empty. The service takes it as the coverage start when it is before 2026-10-01. Otherwise no spreadsheet receivable is counted, and the rule of decision 3 for that case applies (D2 as revised on 2026-12-06).

It is read on every weekly-revenue request, after the open-week check, so a refused week becomes available as soon as a load commits.

Alternatives considered:

- Earliest date across both tables. Rejected by D2: a database with no receivable at all would refuse the current weeks, which answer zeros today.
- A cached or configured date. Rejected: it goes stale after a load, which is the problem the card removes.

### 3. Refuse only a week that ends before the coverage start (D1), with the history loaded

With a spreadsheet receivable loaded before 2026-10-01, `not_covered` applies when `week.end < coverageStart`. The week that contains the coverage start is answered, and its previous week reports what was loaded, zero when nothing was. The web already shows `sem faturamento na semana anterior` for a zero previous total.

Without spreadsheet history, the review of 2026-12-06 reverts D1: S1-16's rule stays, and a week is answered only when it and its previous week start on or after 2026-10-01. The first week is therefore 2026-10-12, as before this change. Otherwise the week of 2026-09-28 would sum only Thursday to Sunday without warning, and the week of 2026-10-05 would compare with that partial week, so the web would show a false rise as a percentage. That is the misleading comparison S1-16 refused, and it would be the state of production until the load and of the staging database.

The `not_covered` detail names the coverage start date with the history loaded, and 2026-10-12 without it. Clients read `reason`, never `detail` (decision of 2026-11-29).

The `open` check still runs first, so a future week is `open`, never `not_covered`.

Alternatives considered:

- Keep S1-16's rule (the previous week must also be covered) with the history loaded. Rejected by D1: the first one or two weeks of the history would be unreachable. Without the history it is kept, as above.
- Refuse a week that starts before the coverage start. Rejected by D1: the week of the first title would only appear when that title fell on a Monday.

### 4. Attribution unchanged (D3)

Spreadsheet receivables are attributed to the customer's current seller and state from `customers`. This keeps the requirement "Revenue follows the current seller" as Antonio decided for S1-16. It also keeps old and new weeks comparable per seller.

This is the same open point as the ERP revenue: [ADR-0004](../../../docs/adr/0004-seller-assignment-history.md) records the seller history but leaves revenue with the current seller, so a portfolio transfer also moves the spreadsheet revenue of past weeks. Task S2-21 (former seller's history and revenue by the seller of the time) changes that for both sources.

The historical seller of `history_orders` is not used. Using it would change that requirement, and S2-10 left unresolved sellers in quarantine.

### 5. Contract and documentation

- Route, query schema, response schema and `reason` enum stay the same.
- The operation description drops "Weeks are available from 2026-10-12". It and the `not_covered` description state both cases: with the history, the week ends before the first spreadsheet receivable; without it, the week or its previous week starts before 2026-10-01.
- `openapi.json` is regenerated with `pnpm openapi:generate`.

### ADR evaluation

No ADR:

- the decision is local to the sales-dashboard module;
- it applies RN-17 and the cross-source rule already written in the `legacy-history-load` spec;
- it is reversible by reverting this change.

ADR-0008 (Recife business calendar) is unchanged.

## Risks / Trade-offs

- **Partial first week.** The week that contains the first loaded receivable compares with a previous week of zero. This was accepted in D1; the web says `sem faturamento na semana anterior` instead of a percentage.
- **Residue with the history loaded.** When the first spreadsheet receivable does not fall on a Monday, the second week compares with a partial first week (January 2025 in the current files). This is recorded, not handled.
- **Before the production load.** Until Antonio loads the history in production, and in the staging database, no spreadsheet receivable is loaded: the first week stays 2026-10-12, and 2026-09-28 and 2026-10-05 answer 400 `not_covered` as before this change (review of 2026-12-06).
- **Spreadsheet rows left out.** Quarantined or pending spreadsheet titles, and titles of customers missing from the local copy, are not in the sums. Old weeks can therefore be lower than the spreadsheet's raw total; the history load report (S2-11) lists those rows.
- **Two reads per request.** Coverage and revenue are separate reads, so a load that commits between them can make one request see the old coverage with the new sums. The result is still a valid answer for one of the two states. It is read only, and the next request sees the new state.
- **Cost.** Without an index on `issued_on`, both the union and the minimum date scan the history table, a few thousand rows. The PRD's 3 s dashboard target leaves room; there is no index change.
