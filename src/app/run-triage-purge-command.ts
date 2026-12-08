import type { Logger } from "pino";

interface TriagePurgeCommandOptions {
  purge: (at: Date) => Promise<number>;
  now: () => Date;
  log: Pick<Logger, "info">;
  write: (line: string) => void;
}

export async function runTriagePurgeCommand({
  purge,
  now,
  log,
  write,
}: TriagePurgeCommandOptions): Promise<number> {
  const at = now();
  const purged = await purge(at);
  log.info({ purged, at: at.toISOString() }, "Expired triage PDFs purged");
  write(`${at.toISOString()}: purged ${String(purged)} triage PDFs.`);
  return purged;
}
