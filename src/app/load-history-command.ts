import type { Database } from "../shared/database/create-database.js";
import { readPreparedGeneration } from "./history-preflight.js";
import { writePreparedHistory } from "./history-writer.js";

export { readPreparedGeneration } from "./history-preflight.js";

export async function runHistoryLoadCommand(options: {
  privateRoot: string;
  dryRun: boolean;
  production: boolean;
  confirmProduction: boolean;
  database?: Database;
  databaseUrl?: string | undefined;
  openDatabase?: () => Promise<Database>;
  write: (line: string) => void;
}): Promise<number> {
  if (options.production && !options.dryRun && !options.confirmProduction) {
    options.write("Production confirmation required.");
    return 1;
  }
  let prepared;
  try {
    prepared = await readPreparedGeneration(options.privateRoot);
  } catch {
    options.write("Invalid prepared generation.");
    return 1;
  }
  for (const row of prepared.counts) {
    options.write(
      `${row.sourceFile}: read ${String(row.read)}, loaded ${String(row.loaded)}, discarded ${String(row.discarded)}, pending ${String(row.pending)}, corrected ${String(row.corrected)}`,
    );
  }
  const reasons = new Map<string, number>();
  for (const entry of prepared.issues) {
    const key = `${entry.sourceFile}: ${entry.action}/${entry.reason}`;
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
  for (const [key, count] of [...reasons].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    options.write(`${key} ${String(count)}`);
  }
  if (options.dryRun) return 0;
  if (!options.databaseUrl || !URL.canParse(options.databaseUrl)) {
    options.write("Database target is unavailable.");
    return 1;
  }
  const target = new URL(options.databaseUrl);
  if (target.protocol !== "postgresql:") {
    options.write("Database target is unavailable.");
    return 1;
  }
  options.write(`Database host: ${target.hostname}`);
  let database = options.database;
  const owned = !database;
  try {
    database ??= await options.openDatabase?.();
    if (!database) throw new Error("Database unavailable");
    const result = await writePreparedHistory(database, prepared, (code) => {
      options.write(`Database error code: ${code}`);
    });
    options.write(
      result === "completed"
        ? "History load completed."
        : result === "busy"
          ? "History load busy."
          : "History load failed.",
    );
    return result === "completed" ? 0 : 1;
  } catch {
    options.write("History load failed.");
    return 1;
  } finally {
    if (owned) await database?.$disconnect();
  }
}
