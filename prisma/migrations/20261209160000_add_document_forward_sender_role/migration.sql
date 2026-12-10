-- Keeps the role the sender had when forwarding (S3-18 audit): the lists must
-- not follow a later change of the user's role. Additive: the column is added
-- empty, filled from the user row, then made mandatory.
ALTER TABLE "document_forwards" ADD COLUMN "forwarded_by_role" VARCHAR(16);

UPDATE "document_forwards" f
SET "forwarded_by_role" = u."role"::text
FROM "users" u
WHERE u."id" = f."forwarded_by_user_id";

ALTER TABLE "document_forwards" ALTER COLUMN "forwarded_by_role" SET NOT NULL;

ALTER TABLE "document_forwards"
  ADD CONSTRAINT "document_forwards_forwarded_by_role_known"
  CHECK ("forwarded_by_role" IN ('SELLER', 'MANAGER'));
