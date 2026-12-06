## Why

The weekly revenue answers 400 `not_covered` for every week that starts before 2026-10-12, because the ERP copy only has receivables issued from 2026-10-01. S2-10 loaded the spreadsheet receivables issued before that date into `history_receivables`, so Fernanda can now go back to 2025. Task S2-22 (Back 11) resolves the flag recorded in `docs/changes/add-sales-dashboard.md` when S1-16 shipped.

## What Changes

- The weekly revenue sums two sources under RN-17: spreadsheet receivables (`history_receivables`) for issue dates before 2026-10-01 and ERP receivables (`receivables`) from 2026-10-01. A title is counted at most once: when the ERP copy has a title in its period, the spreadsheet copy with the same number and customer is left out (RN-09).
- Spreadsheet receivables follow the existing attribution rule: the customer's current seller and state from the local customer copy, and a receivable without a local customer is left out (Kaio, 2026-12-05, D3).
- Coverage starts at the earliest issue date in `history_receivables` (Kaio, 2026-12-05, D2).
- **BREAKING (accepted range):** with the history loaded, `reason: "not_covered"` applies only to a week that ends before the coverage start (Kaio, 2026-12-05, D1). The week that contains the coverage start is accepted, and its previous week reports what was loaded, possibly zero. The fixed earliest `weekStart` constant of 2026-10-12 is removed.
- Without spreadsheet receivables, S1-16's rule stays (review of 2026-12-06, reverting D1 and D2 for that case): a week is covered only when it and its previous week start on or after 2026-10-01, so the first week is still 2026-10-12 and the weeks of 2026-09-28 and 2026-10-05 keep answering 400.
- With the history loaded, the 400 detail names the coverage start date; without it, it names 2026-10-12. The `reason` values and the response body schema do not change.
- The OpenAPI descriptions of the operation and of `not_covered` are updated and `openapi.json` is regenerated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sales-dashboard`: the weekly revenue sums the spreadsheet receivables before 2026-10-01 and the ERP receivables from that date, each title once; the chosen-week requirement refuses as `not_covered` only a week that ends before the first loaded receivable when the history is loaded, and keeps 2026-10-12 as the first week without it.

## Impact

- **Code:** `src/modules/sales-dashboard/sales-dashboard.service.ts` (coverage rule and constants), `sales-dashboard.repository.ts` (revenue query over both tables and the coverage start read), `sales-dashboard.openapi.ts`, and their tests. `src/app` wiring does not change.
- **API:** same route, parameters, response schema and `reason` values. More weeks answer 200; the 400 detail text changes. Clients must keep reading `reason`, never `detail` (decision of 2026-11-29). The web portal change of the same task (pta-web, `feat/s2-22-semanas-antigas`) replaces its fixed earliest week with that `reason`.
- **Database:** read only. No migration: `history_receivables` already exists (S2-10, migration `20261202000000_add_legacy_history`) and its check constraint already keeps its issue dates before 2026-10-01.
- **Security:** no change. The route stays limited to `MANAGER` and `FINANCE`; no new data leaves the server, since spreadsheet receivables are summed the same way as ERP receivables.
- **Observability:** no change. Request logs keep leaving out the query string and figures.
- **Documentation:** a change summary in `docs/changes/include-history-in-weekly-revenue.md`.
- **Out of scope:** month-by-month revenue (F15), the overdue-customers list (it keeps reading only ERP receivables), credit availability, quarantined or pending spreadsheet rows, and any change to the history load.
