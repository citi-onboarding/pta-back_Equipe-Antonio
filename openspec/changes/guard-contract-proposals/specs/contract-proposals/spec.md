## ADDED Requirements

### Requirement: One paid read per document across instances

A proposal request SHALL reserve the document before the model is called. While
another instance holds a live reservation, the request MUST answer 409
`contract-proposal-in-progress` without calling the model; this is an exception
to answering 201 for a new or pending proposal. A failed read MUST release the
reservation. A reservation older than the takeover time SHALL be taken over, and
its former holder MUST NOT create a proposal.

#### Scenario: Another instance is reading

- **WHEN** a second instance receives a request for a document being read
- **THEN** it answers 409 `contract-proposal-in-progress`, and one run exists

#### Scenario: Failure releases the reservation

- **WHEN** a read fails and the manager asks again
- **THEN** the document is read again and a proposal is created

#### Scenario: Abandoned reservation

- **WHEN** a reservation is older than the takeover time
- **THEN** a new request takes it over and the old token creates nothing

#### Scenario: Recent reservation

- **WHEN** a reservation is newer than the takeover time
- **THEN** the request is refused as in progress

### Requirement: Proposal requests share the paid analysis limit

`POST /api/v1/document-triage/{id}/contract-proposal` SHALL count in the same
hourly per-user limit as the upload and the order draft only when the model may
be paid: after the reservation and right before the analysis, as the order
draft does. It answers 429 when the limit is reached, without calling the model,
and frees the reservation. A request that returns the stored proposal, or is
refused as decided, in progress, missing or with the AI off, MUST NOT count.
Reading, confirming and discarding MUST NOT count. A caller without the MANAGER
role MUST be refused before counting.

#### Scenario: Limit reached

- **WHEN** a manager used the limit with an upload and a proposal
- **THEN** the next proposal request answers 429 and no model call is made
- **AND** another manager is not affected

#### Scenario: Requests that pay nothing

- **WHEN** a manager reopens a stored proposal, or is refused because another
  instance is reading the document
- **THEN** the request does not count in the limit

### Requirement: A failed contract extraction is traceable

A failed extraction SHALL log one line with the document id, a category, the
provider status and request id when known, and the duration, never document
text. A refused budget SHALL answer 503 "Limite de uso da IA atingido" and log
its own code.

#### Scenario: Provider failure

- **WHEN** the provider fails
- **THEN** the answer is 503 and the log has category, status and request id

#### Scenario: Budget exhausted

- **WHEN** the AI budget refuses the run, before or at admission
- **THEN** the answer is 503 "Limite de uso da IA atingido" and nothing is stored

### Requirement: Instructions in a contract are reported

The extraction SHALL report whether the document addresses instructions to the
system. The proposal SHALL keep that flag as `maliciousInstruction`, the run
SHALL record the fixed reported-instruction step, and no rule MUST change.

#### Scenario: Hostile contract

- **WHEN** the PDF asks to approve or register the contract
- **THEN** the proposal is only pending, flagged, with the step recorded

#### Scenario: Proposal made before the flag

- **WHEN** an older proposal is read
- **THEN** `maliciousInstruction` is false

#### Scenario: Answer without the flag

- **WHEN** the model answer omits the flag
- **THEN** it is treated as invalid output

### Requirement: The extracted notice is confirmed explicitly

This narrows the use of the extracted notice at confirmation: when the proposal
has `noticeDays`, including zero, confirmation without `noticeDays` MUST answer
422 and store nothing. Without an extracted notice, 30 days still apply.

#### Scenario: Notice read and not sent

- **WHEN** the proposal read 45 days and the body omits `noticeDays`
- **THEN** the answer is 422 and the proposal stays pending

#### Scenario: Source expired

- **WHEN** the PDF expired and the proposal has a notice
- **THEN** `noticeDays` is still required

#### Scenario: No notice read

- **WHEN** the proposal has no notice and the body omits it
- **THEN** the contract has 30 days

### Requirement: Local evaluation of recorded contract readings

A command SHALL compare recorded extraction answers with a human answer sheet,
using the same end date calculation as the API, and report per contract the
correct and wrong fields, excerpt presence, human corrections, time, calls and
cost, plus the count of contracts with correct dates. It MUST NOT call the model
and MUST NOT print document text.

#### Scenario: Report

- **WHEN** the command runs on valid files
- **THEN** it prints the counts and no excerpt

#### Scenario: Invalid files

- **WHEN** a required field is missing
- **THEN** it refuses and prints no report
