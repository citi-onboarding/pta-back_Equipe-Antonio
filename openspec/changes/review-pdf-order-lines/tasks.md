## 1. Line evidence

- [x] 1.1 Red: tests for printed code and proposed code evidence
- [x] 1.2 Green and refactor the classification

## 2. Stored review

- [x] 2.1 Red, green: additive migration and storage of decisions and review
- [x] 2.2 Red, green: review route, checks and imported-lines fields
- [x] 2.3 Red, green: concurrency with PostgreSQL

## 3. Submission gate

- [x] 3.1 Red, green: 409 `import-review-required`, S3-39 rule for manual orders
- [x] 3.2 Red, green: with sending off, a PDF order hears the 409 before the 503
- [x] 3.3 Red, green: an excluded matched line whose item stays is refused (422)
- [x] 3.4 Red, green: the catalog is read once per draft

## 4. Contract, evaluation, documentation

- [x] 4.1 OpenAPI regenerated and tested
- [x] 4.2 Offline evaluation command with synthetic example
- [x] 4.3 ADR-0042 and change summary
- [x] 4.4 Typecheck, tests, integration, container and `openspec validate --strict`

## 5. Archive order

`prove-ai-human-decision` adds the requirement "Review confirmation before
sending" that this change modifies. Archive `prove-ai-human-decision` first:
archived after this change, it would bring back its older text.
