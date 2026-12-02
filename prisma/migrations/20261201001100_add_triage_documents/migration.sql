CREATE TYPE "TriageDocumentStatus" AS ENUM ('processing', 'classified', 'unreadable', 'failed');
CREATE TYPE "TriageDocumentType" AS ENUM ('order', 'contract', 'other');

CREATE TABLE "triage_documents" (
    "id" UUID NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "page_count" INTEGER,
    "sha256" CHAR(64) NOT NULL,
    "content" BYTEA NOT NULL,
    "status" "TriageDocumentStatus" NOT NULL,
    "document_type" "TriageDocumentType",
    "customer_code" TEXT,
    "result" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delete_after" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "triage_documents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "triage_documents_uploaded_by_user_id_created_at_id_idx" ON "triage_documents"("uploaded_by_user_id", "created_at" DESC, "id" DESC);
CREATE INDEX "triage_documents_created_at_id_idx" ON "triage_documents"("created_at" DESC, "id" DESC);
CREATE INDEX "triage_documents_delete_after_idx" ON "triage_documents"("delete_after");

ALTER TABLE "triage_documents" ADD CONSTRAINT "triage_documents_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
