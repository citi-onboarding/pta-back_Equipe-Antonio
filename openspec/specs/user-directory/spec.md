# user-directory Specification

## Purpose

Let the administrator see, without database access, which accounts can enter the portal, with which role and seller code.

## Requirements

### Requirement: Administrator lists every portal account

The API SHALL answer `GET /api/v1/users` from an administrator with `{ users: [...] }` holding every portal account, each with its id, e-mail, role and seller code (null when the account has none), ordered by e-mail in code point order. Stored e-mails and seller codes SHALL be returned exactly as stored.

#### Scenario: Accounts of every role, ordered by e-mail

- **WHEN** accounts of the four roles were created out of e-mail order and an administrator requests the list
- **THEN** the API responds 200 with every account, ordered by e-mail in code point order, each with `id`, `email`, `role` and `sellerCode`

#### Scenario: No account to list

- **WHEN** an administrator requests the list and no account is available
- **THEN** the API responds 200 with `{ "users": [] }`

#### Scenario: Unusual stored values

- **WHEN** a stored e-mail is not a well-formed address and a seller code carries accents and spaces or is absent
- **THEN** the API responds 200 and returns those values byte for byte, with null for the absent code

### Requirement: Only administrators with a live session read the list

The route SHALL require a valid session and the ADMIN role, checked on the server with the role stored at the time of the request. A request without a valid session SHALL receive 401 and a SELLER, MANAGER or FINANCE session SHALL receive 403, both as Problem Details without any account data and without reading any account.

#### Scenario: Non-administrator roles

- **WHEN** a SELLER, MANAGER or FINANCE session requests the list
- **THEN** the API responds 403 with no e-mail in the body and reads no account

#### Scenario: Anonymous, unknown or expired session

- **WHEN** a request has no session token, an unknown token or an expired administrator session
- **THEN** the API responds 401 with no e-mail in the body

#### Scenario: Role removed during a live session

- **WHEN** an administrator with a live session has the role changed to SELLER and requests the list with the same token
- **THEN** the API responds 403

### Requirement: The list carries no credential or session data

Each item SHALL carry only `id`, `email`, `role` and `sellerCode`. Password hashes, token digests and session data MUST NOT appear in the response. The published contract SHALL declare the route behind the session scheme with the responses 200, 401, 403 and 500.

#### Scenario: Stored credentials stay on the server

- **WHEN** an administrator lists accounts that have a stored password hash and a live session
- **THEN** the response contains neither the hash nor the token digest, and every item has exactly the four declared fields

#### Scenario: Extra data is stripped

- **WHEN** the data handed to the route carries a password hash or session records
- **THEN** the response omits them

#### Scenario: Published contract

- **WHEN** the generated API contract is inspected
- **THEN** `GET /api/v1/users` uses the session scheme, declares 200, 401, 403 and 500, and an item declares exactly the four fields

### Requirement: Account data never reaches logs or error responses

The API MUST NOT write listed e-mails to logs. When reading or validating the list fails, it SHALL answer a generic 500 Problem Details with no e-mail.

#### Scenario: Successful listing

- **WHEN** an administrator lists the accounts
- **THEN** no log line contains any listed e-mail

#### Scenario: Failure while reading or validating

- **WHEN** reading the accounts fails, or an account does not satisfy the response contract
- **THEN** the API responds with a generic 500, and neither the body nor the log contains an e-mail from the invalid data
