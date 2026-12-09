interface TriagePurgeRepositories {
  documents: { purgeExpired(now: Date): Promise<number> };
  imports: { purgeExpiredPrintedText(now: Date): Promise<number> };
  proposals: { purgeExpiredEvidence(now: Date): Promise<number> };
  forwards: { purgeExpiredSummaries(now: Date): Promise<number> };
}

/**
 * Clears what was copied from expired PDFs (order line text, contract proposal
 * excerpts, ADR-0027, and the summary of a forwarded document) before the PDF
 * bytes, so a failed step leaves the PDF for the next run. Answers the number
 * of PDFs cleared.
 */
export async function purgeExpiredTriageData(
  { documents, imports, proposals, forwards }: TriagePurgeRepositories,
  now: Date,
): Promise<number> {
  await imports.purgeExpiredPrintedText(now);
  await proposals.purgeExpiredEvidence(now);
  await forwards.purgeExpiredSummaries(now);
  return documents.purgeExpired(now);
}
