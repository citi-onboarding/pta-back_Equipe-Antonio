# history-load-report Specification

## Purpose

Let the administrator read, without database access, what the latest completed legacy history load read, corrected, discarded and left pending, per source file and per problem, so the load can be checked during acceptance (RN-16).

## Requirements

### Requirement: Latest completed load summary

The API SHALL expose to an administrator a summary of the latest completed `history_load` run, chosen by the highest run id, as the production guide selects it. The summary SHALL identify the run (id, start, end and generation digest) and list, in source-file name order, each source file counted by that run with its read, loaded, corrected, discarded and pending line counts exactly as recorded for that run. For each source file it SHALL also list the problems of that run's generation, one entry per action (`corrected`, `discarded` or `pending`) and fixed reason code, with the number of recorded decisions for that pair. A loaded line without a correction (reason `accepted`) MUST NOT appear as a problem. Runs that are running, interrupted or failed MUST NOT replace the latest completed run, and decisions recorded for any other generation MUST NOT be counted.

#### Scenario: Summary of the latest completed load

- **WHEN** an administrator requests the summary after a completed load whose counts for the orders file are 15,359 read, 15,311 loaded, 412 corrected, 30 discarded and 18 pending
- **THEN** the response identifies that run and its generation and lists the orders file with exactly those five counts
- **AND** the file's problems list each action and reason pair with its number of decisions, ordered by action and reason

#### Scenario: Accepted lines are not problems

- **WHEN** the generation records loaded lines with the reason `accepted` and other lines with correction, discard or pending reasons
- **THEN** no problem entry has the action `loaded` or the reason `accepted`

#### Scenario: Latest load chosen by run id

- **WHEN** two completed loads exist and the one with the higher run id has an earlier start time
- **THEN** the summary and the list report the load with the higher run id

#### Scenario: Counts written by the history loader

- **WHEN** the S2-10 writer stores a generation with pending, discarded and corrected lines, including a title line with two correction reasons, and later stores the same generation again
- **THEN** each file's counts equal the prepared counts, each problem count equals the prepared decisions with that file, action and reason, and the second load answers with its own run id and the same summary and list

#### Scenario: Newer failed or running attempt

- **WHEN** a completed load is followed by a newer `history_load` run that failed, was interrupted or is still running
- **THEN** the summary still reports the completed run and its counts

#### Scenario: Newer completed load with another generation

- **WHEN** a second completed load used a different generation than the first
- **THEN** the summary reports only the second run's counts and the problems of its generation, without adding decisions from the first generation

#### Scenario: ERP synchronization runs are ignored

- **WHEN** an `erp_sync` run is newer than the latest completed history load
- **THEN** the summary still reports the history load run

#### Scenario: No completed load

- **WHEN** no `history_load` run has completed, including when only failed, interrupted or running attempts exist
- **THEN** the summary responds with success, no run and an empty file list

#### Scenario: Completed run without counts

- **WHEN** the latest completed `history_load` run has no per-file counts
- **THEN** the summary identifies the run with no generation and an empty file list, and the list is empty with a total of zero

### Requirement: Paginated list of corrected, discarded and pending lines

The API SHALL expose to an administrator one page of the decisions of the latest completed load's generation whose action is `corrected`, `discarded` or `pending`. Each entry SHALL carry only the source file, the source line number, the action and the fixed reason code. Entries SHALL be ordered by source file, then line number, then action, then reason. The list SHALL accept an optional exact source-file filter, an optional exact reason-code filter, a page number from 1 to 100,000 (default 1) and a page size from 1 to 100 (default 50), and SHALL report the page, the page size and the total number of matching entries. Filters that match nothing SHALL produce an empty page, not an error. Without a completed load the list SHALL be empty with a total of zero.

#### Scenario: Filter by file and reason

- **WHEN** an administrator requests the list with the orders file and the reason `customer_unmatched`
- **THEN** every entry is from that file with that reason, the total counts only those entries, and line 8231 appears with the action `pending`

#### Scenario: Only problems of the current generation

- **WHEN** the generation has loaded `accepted` decisions and an older generation has other decisions
- **THEN** no entry has the action `loaded` and no entry comes from the older generation

#### Scenario: Paging and order

- **WHEN** more entries match than the page size
- **THEN** the page holds at most the page size entries in file, line, action and reason order, the next page continues without repeating an entry, and a page past the end is empty with the same total

#### Scenario: Unknown filter value

- **WHEN** the file or reason filter is well formed but matches no decision
- **THEN** the response is an empty page with a total of zero

#### Scenario: Invalid query

- **WHEN** the page is zero, negative, above 100,000 or not an integer, the page size is outside 1 to 100, the file filter is empty or longer than 200 characters, or the reason filter is not a lowercase code of at most 64 characters
- **THEN** the API responds with a 400 validation problem and reads no decision

#### Scenario: Stored values beyond the query limits

- **WHEN** a stored decision has a reason code longer than 64 characters or a source file name longer than 200 characters
- **THEN** the summary and the list still respond with success and carry that value

#### Scenario: No completed load

- **WHEN** no `history_load` run has completed
- **THEN** the list responds with success, no items and a total of zero

### Requirement: Administrator-only access without personal data

Both history load routes SHALL require a valid session and the ADMIN role, checked on the server for every request. A request without a valid session SHALL receive 401 and a session with the SELLER, MANAGER or FINANCE role SHALL receive 403, in both cases without reading any load data. Every response SHALL be validated against its declared schema and SHALL carry only the declared fields; the declared fields MUST NOT include contact names, phone numbers, e-mail addresses or original spreadsheet values.

#### Scenario: Non-administrator roles

- **WHEN** a SELLER, MANAGER or FINANCE session requests the summary or the list
- **THEN** the API responds 403 and reads no load data

#### Scenario: Anonymous or expired session

- **WHEN** a request has no session token, an unknown token or an expired session
- **THEN** the API responds 401 and reads no load data

#### Scenario: Undeclared fields never leave the server

- **WHEN** the stored data handed to a route carries an extra contact-like field such as an e-mail or phone
- **THEN** the response omits that field and contains only the declared fields

#### Scenario: Published contract has no contact fields

- **WHEN** the generated API contract is inspected
- **THEN** both routes are listed with the session scheme, and their response schemas declare no contact name, phone or e-mail property
