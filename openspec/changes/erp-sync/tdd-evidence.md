# S1-05 TDD evidence

## Customer listing: first incremental page request

The test uses an injected HTTP transport to capture the request for page 2 of updated customers and return a synthetic ERP page.

Command: `pnpm test src/shared/erp/erp-client.test.ts -t "reads an incremental customer page"`

1. The initial run stopped during collection: `Cannot find module './erp-client.js'` and `Tests  no tests`. No assertion ran.
2. The task owner explicitly approved a temporary exception to the Red-phase rule. We added the factory and method signatures to the new ERP module so Vitest could call it. The placeholder resolves to `undefined` and performs no I/O.
3. With the same test and command, Vitest reported `Tests  1 failed (1)` at `expect(requests).toHaveLength(1)`: `expected [] to have a length of 1 but got +0`. This is the Red evidence. The later assertions about request contents and response data still await Green.
4. After implementing the customer listing, the same command and unchanged test reported `Tests  1 passed (1)`. The injected transport saw one GET to the configured origin, the expected query parameters and the team key header. The decoded page preserved the customer and its credit limit in integer cents. The Zod schema follows the required properties and types of Cliente in the ERP Swagger. This scenario covers a successful response.
