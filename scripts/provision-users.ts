import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import "dotenv/config";
import { z } from "zod";

import { seedUsers } from "../prisma/seed-users.js";
import { Role } from "../src/shared/database/generated/enums.js";
import { hashPassword } from "../src/shared/security/password.js";

class ProvisioningError extends Error {}

function restrictWindowsFile(path: string) {
  if (process.platform !== "win32") return;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = [Security.AccessControl.FileSecurity]::new()",
    "$acl.SetAccessRuleProtection($true, $false)",
    "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))",
    "[IO.File]::SetAccessControl($env:DISTRILUX_PROVISION_ACL_PATH, $acl)",
    "$actual = [IO.File]::GetAccessControl($env:DISTRILUX_PROVISION_ACL_PATH)",
    "$rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))",
    "if (-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }",
  ].join("; ");
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...process.env, DISTRILUX_PROVISION_ACL_PATH: path },
      stdio: "ignore",
      windowsHide: true,
    },
  );
}

async function syncCredentialDirectory(path: string) {
  if (process.platform === "win32") return;
  const directory = await open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function stageCredentials(path: string, content: string) {
  // Establish access on an empty file before writing any plaintext.
  const empty = await open(path, "wx", 0o600);
  try {
    await empty.close();
    restrictWindowsFile(path);
    const file = await open(path, "r+");
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await syncCredentialDirectory(path);
  } catch {
    // A failed cleanup must not hide why the output could not be prepared.
    await unlink(path).catch(() => undefined);
    throw new ProvisioningError(
      "Private credential output could not be prepared.",
    );
  }
}

interface CsvRow {
  /** Physical line of the file where the row starts; the header is line 1. */
  line: number;
  fields: string[];
}

function malformedQuote(line: number) {
  return new ProvisioningError(
    `Invalid CSV at line ${String(line)}: malformed quote`,
  );
}

function parseCsv(input: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let hasContent = false;
  let line = 1;
  let rowLine = 1;
  let quoteLine = 1;
  const text = input.replace(/^\uFEFF/u, "");

  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += character;
        // A line break inside a quoted field still advances the file line.
        if (character === "\r" && text[index + 1] === "\n") {
          field += "\n";
          index += 1;
          line += 1;
        } else if (character === "\r" || character === "\n") {
          line += 1;
        }
      }
    } else if (character === '"') {
      if (field !== "" || closedQuote) throw malformedQuote(line);
      quoted = true;
      quoteLine = line;
      hasContent = true;
    } else if (character === ",") {
      fields.push(field);
      field = "";
      closedQuote = false;
      hasContent = true;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      // A completely empty line is skipped but still counts as a line.
      if (hasContent) {
        fields.push(field);
        rows.push({ line: rowLine, fields });
      }
      fields = [];
      field = "";
      closedQuote = false;
      hasContent = false;
      line += 1;
      rowLine = line;
    } else {
      if (closedQuote) throw malformedQuote(line);
      field += character;
      hasContent = true;
    }
  }
  if (quoted) {
    throw new ProvisioningError(
      `Invalid CSV at line ${String(quoteLine)}: unclosed quote`,
    );
  }
  if (hasContent) {
    fields.push(field);
    rows.push({ line: rowLine, fields });
  }
  return rows;
}

// The replacement character shows a file saved in a legacy encoding.
const unsafeCharacters = /[\uFFFD\p{Cc}]/u;

function unsafeColumn(columns: Record<string, string>) {
  return Object.entries(columns).find(([, value]) =>
    unsafeCharacters.test(value),
  )?.[0];
}

// The email and the seller code are trimmed before validation. The seller code
// is otherwise kept exactly: the ERP synchronization stores the seller as
// received and the check compares exactly, so no Unicode normalization is
// applied.
const emailSchema = z.email().transform((email) => email.toLowerCase());
const roleSchema = z.enum(Role);

interface ParsedUser {
  line: number;
  email: string;
  role: z.output<typeof roleSchema>;
  sellerCode: string;
}

const expectedHeader = "email,role,seller_code";
const confirmOption = "--confirm-production";
const allowOption = "--allow-seller-without-customers";
const usage = `Usage: pnpm users:provision secrets/<file>.csv [${confirmOption}] [${allowOption}]`;
const maxReportedProblems = 20;

function errorTotal(count: number) {
  return `${String(count)} ${count === 1 ? "error" : "errors"}; nothing was written.`;
}

// Messages come from fixed templates and carry only line numbers and column
// names, never a cell value.
function problemReport(problems: string[]) {
  const lines = problems.slice(0, maxReportedProblems);
  const hidden = problems.length - lines.length;
  if (hidden > 0) lines.push(`... and ${String(hidden)} more`);
  lines.push(errorTotal(problems.length));
  return new ProvisioningError(lines.join("\n"));
}

const databaseErrorCode = /^[A-Z0-9_]{2,40}$/u;

function findDatabaseErrorCode(error: unknown, depth = 0): string | undefined {
  if (typeof error !== "object" || error === null || depth > 3) {
    return undefined;
  }
  for (const key of ["code", "errorCode"]) {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === "string" && databaseErrorCode.test(value)) {
      return value;
    }
  }
  return findDatabaseErrorCode((error as { cause?: unknown }).cause, depth + 1);
}

// The driver message can carry the user name or the host, so it is never shown.
function databaseUnavailableMessage(error: unknown) {
  const code = findDatabaseErrorCode(error);
  return code ? `Database unavailable (code ${code})` : "Database unavailable.";
}

function parseArguments(argv: string[]) {
  const [file, ...extra] = argv;
  const given = new Set<string>();
  for (const argument of extra) {
    if (
      (argument !== confirmOption && argument !== allowOption) ||
      given.has(argument)
    ) {
      throw new ProvisioningError(usage);
    }
    given.add(argument);
  }
  if (!file || file.startsWith("-")) {
    throw new ProvisioningError(usage);
  }
  return {
    file,
    confirmed: given.has(confirmOption),
    allowSellersWithoutCustomers: given.has(allowOption),
  };
}

function sellerNotFoundMessage(lines: number[]) {
  const shown = lines.slice(0, maxReportedProblems).map(String);
  const hidden = lines.length - shown.length;
  const label = lines.length === 1 ? "Line" : "Lines";
  const more = hidden > 0 ? ` and ${String(hidden)} more` : "";
  return `${label} ${shown.join(", ")}${more}: seller_code not found in customers (run the ERP sync first, or use ${allowOption})\n${errorTotal(lines.length)}`;
}

async function main() {
  const { file, confirmed, allowSellersWithoutCustomers } = parseArguments(
    process.argv.slice(2),
  );
  if (process.env.NODE_ENV === "production" && !confirmed) {
    process.stderr.write("Production requires --confirm-production.\n");
    process.exitCode = 1;
    return;
  }

  const inputPath = resolve(file);
  const secretDirectory = resolve("secrets");
  const parent = dirname(inputPath);
  if (
    parent !== secretDirectory ||
    (await realpath(parent)) !== parent ||
    !(await lstat(inputPath)).isFile()
  ) {
    throw new ProvisioningError(
      "The input must be a regular file in the repository secrets directory.",
    );
  }
  const rows = parseCsv(await readFile(inputPath, "utf8"));
  const header = rows.shift();
  // A spreadsheet saved for a Portuguese locale separates columns with ";".
  if (header?.fields.length === 1 && header.fields[0]?.includes(";")) {
    throw new ProvisioningError(
      `Invalid CSV at line ${String(header.line)}: use comma separators (save as "CSV UTF-8")`,
    );
  }
  if (
    header?.fields.length !== 3 ||
    header.fields.join(",") !== expectedHeader
  ) {
    throw new ProvisioningError(`Invalid header. Expected: ${expectedHeader}`);
  }
  if (rows.length === 0)
    throw new ProvisioningError("The CSV has no accounts.");

  // Report every problem in one run, so the operator fixes the file in one pass.
  const blocked = new Set(seedUsers.map(({ email }) => email.toLowerCase()));
  const firstLineOf = new Map<string, number>();
  const problems: string[] = [];
  const users: ParsedUser[] = [];
  for (const { line, fields } of rows) {
    const at = `Line ${String(line)}`;
    if (fields.length !== 3) {
      problems.push(`Invalid CSV at line ${String(line)}: expected 3 columns`);
      continue;
    }
    const [email = "", role = "", sellerCode = ""] = fields;
    const unsafe = unsafeColumn({ email, role, seller_code: sellerCode });
    if (unsafe) {
      problems.push(
        `${at}: invalid characters in ${unsafe} (save as "CSV UTF-8")`,
      );
      continue;
    }
    const address = emailSchema.safeParse(email.trim());
    const parsedRole = roleSchema.safeParse(role);
    const seller = sellerCode.trim();
    const before = problems.length;
    if (!address.success) problems.push(`${at}: invalid email`);
    if (!parsedRole.success) {
      problems.push(`${at}: invalid role`);
    } else if (parsedRole.data === Role.SELLER) {
      if (seller === "") problems.push(`${at}: SELLER requires seller_code`);
    } else if (seller !== "") {
      problems.push(`${at}: seller_code must be empty for ${parsedRole.data}`);
    }
    if (address.success) {
      if (blocked.has(address.data)) {
        problems.push(`${at}: test seed email is not allowed`);
      } else {
        const first = firstLineOf.get(address.data);
        if (first === undefined) firstLineOf.set(address.data, line);
        else problems.push(`${at}: duplicate of line ${String(first)}`);
      }
    }
    if (problems.length === before && address.success && parsedRole.success) {
      users.push({
        line,
        email: address.data,
        role: parsedRole.data,
        sellerCode: seller,
      });
    }
  }
  if (problems.length > 0) throw problemReport(problems);

  const { env } = await import("../src/shared/config/env.js");
  const target = new URL(env.DATABASE_URL);
  if (
    !target.hostname ||
    target.hostname.includes("%") ||
    target.pathname.length <= 1 ||
    target.searchParams.has("host") ||
    target.searchParams.has("port")
  ) {
    throw new ProvisioningError("Invalid database target.");
  }
  const { createDatabase } =
    await import("../src/shared/database/create-database.js");
  const db = createDatabase();
  const output = join(secretDirectory, `provisioned-${randomUUID()}.csv`);
  const pending = `${output}.pending`;
  const recovery = {
    connected: false,
    staged: false,
    commitRequested: false,
  };
  const report = { sellersWithoutCustomers: 0 };
  try {
    process.stdout.write(`Database host: ${target.hostname}\n`);
    const count = await db.$transaction(
      async (tx) => {
        // Serialize provisioning across hosts without modifying the schema.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1158080901)`;
        recovery.connected = true;

        // Test accounts share one password and must never reach production.
        // This runs even when no new account would be created.
        const seedAccounts = await tx.user.count({
          where: {
            email: {
              in: seedUsers.map(({ email }) => email),
              mode: "insensitive",
            },
          },
        });
        if (seedAccounts > 0) {
          throw new ProvisioningError(
            "Test seed accounts exist in the target database.",
          );
        }

        const existing = await tx.user.findMany({
          where: {
            email: { in: users.map(({ email }) => email), mode: "insensitive" },
          },
          select: { email: true },
        });
        const stored = new Set(
          existing.map(({ email }) => email.toLowerCase()),
        );
        const newUsers = users.filter(({ email }) => !stored.has(email));
        if (newUsers.length === 0) return 0;

        // Seller checks depend on the synchronized customers, so they run only
        // for sellers this run would create. Existing accounts are not checked.
        const newSellers = newUsers.filter(({ role }) => role === Role.SELLER);
        if (newSellers.length > 0) {
          if ((await tx.customer.count()) === 0) {
            throw new ProvisioningError(
              "No customers in the target database. Run the initial ERP sync first.",
            );
          }
          const known = new Set(
            (
              await tx.customer.findMany({
                where: {
                  sellerCode: {
                    in: [...new Set(newSellers.map((s) => s.sellerCode))],
                  },
                },
                select: { sellerCode: true },
                distinct: ["sellerCode"],
              })
            ).map(({ sellerCode }) => sellerCode),
          );
          const missing = newSellers.filter(
            ({ sellerCode }) => !known.has(sellerCode),
          );
          if (missing.length > 0) {
            if (!allowSellersWithoutCustomers) {
              throw new ProvisioningError(
                sellerNotFoundMessage(missing.map(({ line }) => line)),
              );
            }
            report.sellersWithoutCustomers = missing.length;
          }
        }

        if (
          (await readdir(secretDirectory)).some((name) =>
            /^provisioned-.*\.csv\.pending$/u.test(name),
          )
        ) {
          throw new ProvisioningError(
            "Reconciliation required before retrying. Check pending credential files.",
          );
        }

        const passwords = new Set<string>();
        const accountRows = [];
        const credentialRows = ["email,password"];
        for (const { email, role, sellerCode } of newUsers) {
          let password: string;
          do {
            password = randomBytes(15).toString("base64url");
          } while (passwords.has(password));
          passwords.add(password);
          accountRows.push({
            email,
            role,
            sellerCode: sellerCode || null,
            passwordHash: await hashPassword(password),
          });
          credentialRows.push(`${email},${password}`);
        }

        await stageCredentials(pending, `${credentialRows.join("\n")}\n`);
        recovery.staged = true;
        const created = await tx.user.createMany({ data: accountRows });
        recovery.commitRequested = true;
        return created.count;
      },
      { timeout: 120_000 },
    );

    if (recovery.staged) {
      await link(pending, output);
      await syncCredentialDirectory(output);
      await unlink(pending);
      process.stdout.write(`Credential file: secrets/${basename(output)}\n`);
    }
    if (report.sellersWithoutCustomers > 0) {
      process.stdout.write(
        `Sellers without customers: ${String(report.sellersWithoutCustomers)}\n`,
      );
    }
    process.stdout.write(`Created accounts: ${String(count)}\n`);
  } catch (error) {
    if (recovery.staged && recovery.commitRequested) {
      throw new ProvisioningError(
        `Reconciliation required before retrying. Check secrets/${basename(pending)} and the target database.`,
      );
    }
    // A failed removal must not replace the reason the run failed.
    if (recovery.staged) await unlink(pending).catch(() => undefined);
    if (error instanceof ProvisioningError) throw error;
    // Nothing ran in the database yet: the connection itself failed.
    if (!recovery.connected) {
      throw new ProvisioningError(databaseUnavailableMessage(error));
    }
    throw new ProvisioningError("Provisioning failed before commit.");
  } finally {
    // A failure to disconnect must not replace the result of the run.
    await db.$disconnect().catch(() => undefined);
  }
}

try {
  await main();
} catch (error) {
  // Failures of the database work are turned into a ProvisioningError above.
  // Anything else is unexpected and its text is never printed.
  process.stderr.write(
    `${error instanceof ProvisioningError ? error.message : "Provisioning failed (unexpected error). Nothing was written."}\n`,
  );
  process.exitCode = 1;
}
