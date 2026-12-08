interface TriagePurgeRepositories {
  documents: { purgeExpired(now: Date): Promise<number> };
  imports: { purgeExpiredPrintedText(now: Date): Promise<number> };
}

export async function purgeExpiredTriageData(
  { documents, imports }: TriagePurgeRepositories,
  now: Date,
): Promise<number> {
  await imports.purgeExpiredPrintedText(now);
  return documents.purgeExpired(now);
}
