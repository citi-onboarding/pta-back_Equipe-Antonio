-- One forward per document (S3-18): the primary key is what keeps a double
-- click from recording two.
CREATE TABLE "document_forwards" (
    "triage_document_id" UUID NOT NULL,
    "destination" VARCHAR(16) NOT NULL,
    "summary" VARCHAR(400),
    "forwarded_by_user_id" UUID NOT NULL,
    "forwarded_at" TIMESTAMPTZ(3) NOT NULL,
    "delete_after" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "document_forwards_pkey" PRIMARY KEY ("triage_document_id"),
    CONSTRAINT "document_forwards_triage_document_id_fkey" FOREIGN KEY ("triage_document_id") REFERENCES "triage_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_forwards_forwarded_by_user_id_fkey" FOREIGN KEY ("forwarded_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_forwards_destination_known" CHECK ("destination" IN ('FINANCE', 'MANAGER'))
);

CREATE INDEX "document_forwards_queue_idx" ON "document_forwards"("destination", "forwarded_at" DESC, "triage_document_id" DESC);

CREATE INDEX "document_forwards_sender_idx" ON "document_forwards"("forwarded_by_user_id", "forwarded_at" DESC);
