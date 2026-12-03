import "dotenv/config";

import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { runHistoryLoadCommand } from "../src/app/load-history-command.js";

function parseArgs(args: string[]): {
  dryRun: boolean;
  confirmProduction: boolean;
  privateRoot?: string;
} | null {
  let dryRun = false;
  let confirmProduction = false;
  let privateRoot: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--dry-run" && !dryRun) dryRun = true;
    else if (argument === "--confirm-production" && !confirmProduction)
      confirmProduction = true;
    else if (
      argument === "--private-root" &&
      privateRoot === undefined &&
      args[index + 1] &&
      !args[index + 1]?.startsWith("--")
    ) {
      privateRoot = args[index + 1];
      index += 1;
    } else return null;
  }
  return { dryRun, confirmProduction, ...(privateRoot ? { privateRoot } : {}) };
}

const args = parseArgs(process.argv.slice(2));
let dataRoot: string | undefined;
try {
  dataRoot = await realpath(
    resolve(import.meta.dirname, "..", "analysis", "data"),
  );
} catch {
  // A missing private directory produces a fixed error below.
}
const databaseUrl = process.env.DATABASE_URL;
const host =
  databaseUrl && URL.canParse(databaseUrl) ? new URL(databaseUrl).hostname : "";
const production =
  process.env.NODE_ENV === "production" ||
  (host !== "" && !["localhost", "127.0.0.1", "[::1]"].includes(host));
let privateRoot: string | undefined;
if (args) {
  try {
    privateRoot = args.privateRoot
      ? await realpath(args.privateRoot)
      : dataRoot;
  } catch {
    // The command prints one fixed error below.
  }
}
const part = privateRoot && dataRoot ? relative(dataRoot, privateRoot) : "..";
if (
  !args ||
  !privateRoot ||
  part === ".." ||
  part.startsWith("../") ||
  part.startsWith("..\\") ||
  isAbsolute(part) ||
  (production && args.privateRoot)
) {
  process.stderr.write("Invalid history-load options or private root.\n");
  process.exitCode = 1;
} else {
  process.exitCode = await runHistoryLoadCommand({
    privateRoot,
    dryRun: args.dryRun,
    production,
    confirmProduction: args.confirmProduction,
    databaseUrl,
    openDatabase: async () => {
      const { createDatabase } =
        await import("../src/shared/database/create-database.js");
      return createDatabase();
    },
    write: (line) => process.stdout.write(`${line}\n`),
  });
}
