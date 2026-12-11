## Purpose

Provide the portal and mobile app with a shared feed of contract deadlines and orders waiting for finance, scoped to the authenticated user's responsibilities.

## ADDED Requirements

### Requirement: Notices are scoped to the authenticated role

`GET /api/v1/notices` SHALL return notices for authenticated MANAGER, FINANCE, and SELLER users. A MANAGER SHALL see qualifying notices of both kinds of business event. FINANCE SHALL see only waiting-order notices. SELLER SHALL see only contract notices for customers currently assigned to that seller. The data read SHALL apply the current-assignment condition before retrieving seller contract rows. A seller with a missing, empty, or whitespace-only seller code SHALL receive an empty feed.

#### Scenario: Roles see only their permitted notices

- **WHEN** two seller portfolios have qualifying contracts and a qualifying order is waiting for finance
- **THEN** MANAGER receives both contract notices and the order notice
- **AND** FINANCE receives the order notice only
- **AND** each SELLER receives only the contract notice from their own portfolio

#### Scenario: Customer is reassigned during a seller session

- **WHEN** a customer with a qualifying contract is reassigned
- **THEN** the old seller's next read excludes the notice and the new seller's next read includes it without requiring a new session

#### Scenario: Seller code is unusable

- **WHEN** the seller code is missing, empty, or whitespace-only and qualifying contracts exist, including for customers with matching empty or whitespace-only assignments
- **THEN** the feed is empty

#### Scenario: Request is unauthorized

- **WHEN** the session is missing or expired, or the authenticated role is ADMIN
- **THEN** the response is a safe problem with HTTP 401 for the missing or expired session and HTTP 403 for ADMIN
- **AND** neither notices source is read

### Requirement: Contract notices use the contract list rules

The feed SHALL include contracts in the `notify_by` and `notice_overdue` situations and use the same Recife civil date, renewal deadline, situation precedence, and effective warning window as the contract list. Their kinds SHALL be `contract_notice` and `contract_notice_overdue`, respectively. The reference date SHALL be the renewal notice deadline.

#### Scenario: Effective warning window becomes active

- **WHEN** two contracts have the same notice deadline and monthly minimums of 5,000,000 and 5,000,001 cents respectively
- **THEN** the first contract appears 30 calendar days before the deadline under the default configuration, or 10 days before under a configured window of 10
- **AND** the second contract appears 60 calendar days before the deadline under either configuration
- **AND** each contract is absent one calendar day before its window opens

#### Scenario: The recorded notice deadline predates validity

- **WHEN** the recorded renewal notice deadline of a stored contract falls before its first day of validity
- **THEN** the feed omits the notice before the first day and includes it from that day while its situation qualifies
- **AND** its reference date still uses the recorded renewal notice deadline

#### Scenario: A normal contract that starts later

- **WHEN** a stored contract starts after the Recife day but its renewal notice deadline is on or after its first day
- **THEN** the feed includes the notice as soon as its warning window opens, before the first day of validity

#### Scenario: Amendment deadline and expiry

- **WHEN** a contract ends on its amended date of 2027-02-15 with 60 notice days
- **THEN** the reference date is 2026-12-17 regardless of auto-renewal
- **AND** it is `contract_notice` on the deadline and `contract_notice_overdue` from the next day through the final day of validity
- **AND** it is absent once the contract has expired

### Requirement: Finance notices reflect the current queue entry

The feed SHALL include an order as `order_waiting_finance` only when its current status is AWAITING_FINANCE and strictly more than one business day has elapsed since its latest recorded transition into that status. The reference date SHALL be the Recife civil date of that transition. Elapsed business days SHALL count Monday through Friday after the entry date through the consultation date, inclusive of the consultation date when it is a weekday. Weekday holidays SHALL count.

#### Scenario: Weekend and business-day boundaries

- **WHEN** qualifying-role users read the feed on Monday
- **THEN** an order forwarded the prior Thursday appears and one forwarded Friday does not
- **AND** the Friday order appears on Tuesday if it is still waiting

#### Scenario: No elapsed business days

- **WHEN** an order has an entry on the same civil date or in the future
- **THEN** the order does not appear

#### Scenario: A new entry replaces an older one

- **WHEN** an order enters AWAITING_FINANCE again
- **THEN** its age and reference date follow the most recent entry
- **AND** the notice disappears from the next feed when the order leaves AWAITING_FINANCE

#### Scenario: Recife midnight controls both calculations

- **WHEN** an order entered the queue at 2026-12-05T02:59:59Z and users read at 2026-12-08T02:59:59Z and again at 2026-12-08T03:00:00Z
- **THEN** `asOf` changes from Monday to Tuesday, the order first appears on Tuesday, and its reference date remains 2026-12-04
- **AND** a contract crossing its warning boundary in the same request uses the same `asOf`

### Requirement: The feed has a stable and safe response contract

The successful response SHALL have exactly `asOf` and `notices`. Each notice SHALL have exactly `kind`, `title`, `detail`, `referenceDate`, and `link`. Dates SHALL use Recife civil days in `YYYY-MM-DD` form. Title and detail SHALL use Brazilian Portuguese and include the relevant customer, contract number and deadline for contracts, or the customer, seller, amount in BRL and queue entry date for orders (US-017). Notices SHALL sort by ascending reference date, then kind, then stable contract number or order ID. The read SHALL leave contracts, customers, orders and order history unchanged and make no ERP call.

#### Scenario: Links match the recipient and item

- **WHEN** the feed contains contract and order notices
- **THEN** MANAGER contract links use `/contratos`, SELLER contract links use `/clientes/<encoded customer code>`, and order links use `/pedidos/<encoded order ID>`
- **AND** reserved characters in a routable customer code such as `AC/10 #` are percent-encoded in the path segment
- **AND** SELLER contract links use `/clientes` for codes `.`, `..`, and codes outside the detail API's 1–64-character limit, and codes containing a literal `%2F` or `%2f` sequence that the portal may decode as a slash

#### Scenario: Stable and empty results

- **WHEN** qualifying results include tied reference dates or the underlying read order changes
- **THEN** the sorted response remains stable for the same data and date
- **AND** a successful read with no qualifying items returns an empty array

#### Scenario: Source or response fails

- **WHEN** a permitted source fails, a waiting order has no recorded transition into AWAITING_FINANCE, or a produced response is invalid
- **THEN** the endpoint returns a generic 500 problem without partial notices or leaked storage or validation details
- **AND** errors and logs do not include customer data or the original private storage details
- **AND** a retry with healthy data and a fixed clock returns the complete feed without duplicated items or business record mutations
