## 1. SDD

- [x] 1.1 Define the date invariant and migration approach.
- [x] 1.2 Specify the ERP-customer seed, the refreshed demo terms and the production import guard.

## 2. Red

- [x] 2.1 Write and run boundary tests for import and database enforcement.
- [x] 2.2 Write and run the seed tests: customers present, a customer missing, refreshed terms, other contracts untouched, same-day rerun, seed sources without real identifiers.
- [x] 2.3 Write and run the warning-window route test and the import tests: start date before 0001-01-01, database read failure, production guard, argument order and invalid arguments.

## 3. Green

- [x] 3.1 Validate the import and add an additive database constraint.
- [x] 3.2 Run the focused tests.
- [x] 3.3 Seed the demo contracts for the ERP customers with an upsert of every term.
- [x] 3.4 Guard the production import, parse its arguments and tighten the import messages and start date.
- [x] 3.5 Run the focused tests.

## 4. Refactor

- [x] 4.1 Review the implementation and rerun focused tests.

## 5. Consolidation

- [ ] 5.1 Run typecheck, strict OpenSpec validation, and applicable gates.
- [x] 5.2 Document migration and deployment impact, the seed order, the production guide step and the international transfer record.
