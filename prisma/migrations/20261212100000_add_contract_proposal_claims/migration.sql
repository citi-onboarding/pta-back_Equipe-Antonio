-- One paid read of a contract at a time, across instances. The row disappears
-- when the proposal is stored or the read fails.
CREATE TABLE "contract_proposal_claims" (
    "triage_document_id" UUID NOT NULL,
    "claim_token" UUID NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "contract_proposal_claims_pkey" PRIMARY KEY ("triage_document_id")
);

ALTER TABLE "contract_proposal_claims"
    ADD CONSTRAINT "contract_proposal_claims_triage_document_id_fkey"
    FOREIGN KEY ("triage_document_id") REFERENCES "triage_documents"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
