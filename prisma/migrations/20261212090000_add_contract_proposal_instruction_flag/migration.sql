-- Whether the contract PDF addressed instructions to the system. Proposals made
-- before the flag read as false.
ALTER TABLE "contract_proposals"
    ADD COLUMN "malicious_instruction" BOOLEAN NOT NULL DEFAULT false;
