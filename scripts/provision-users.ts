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
    await unlink(path);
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

function parseCsv(input: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let hasContent = false;
  let line = 1;
  let rowLine = 1;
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
      if (field !== "" || closedQuote) throw new Error("Invalid CSV");
      quoted = true;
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
      if (closedQuote) throw new Error("Invalid CSV");
      field += character;
      hasContent = true;
    }
  }
  if (quoted) throw new Error("Invalid CSV");
  if (hasContent) {
    fields.push(field);
    rows.push({ line: rowLine, fields });
  }
  return rows;
}

// The replacement character shows a file saved in a legacy encoding.
const unsafeCharacters = /[\uFFFD\p{Cc}]/u;

function assertCleanText(line: number, columns: Record<string, string>) {
  for (const [column, value] of Object.entries(columns)) {
    if (unsafeCharacters.test(value)) {
      throw new ProvisioningError(
        `Line ${String(line)}: invalid characters in ${column} (save as "CSV UTF-8")`,
      );
    }
  }
}

// Inputs are trimmed before parsing. The seller code is otherwise kept exactly:
// the ERP synchronization stores the seller as received and the check compares
// exactly, so no Unicode normalization is applied.
const userSchema = z
  .object({
    email: z.email().transform((email) => email.toLowerCase()),
    role: z.enum(Role),
    sellerCode: z.string(),
  })
  .refine(({ role, sellerCode }) =>
    role === Role.SELLER ? sellerCode.length > 0 : sellerCode === "",
  );

const confirmOption = "--confirm-production";
const allowOption = "--allow-seller-without-customers";

function parseArguments(argv: string[]) {
  const [file, ...extra] = argv;
  const given = new Set<string>();
  for (const argument of extra) {
    if (
      (argument !== confirmOption && argument !== allowOption) ||
      given.has(argument)
    ) {
      throw new ProvisioningError("Invalid arguments.");
    }
    given.add(argument);
  }
  if (!file || file.startsWith("-")) {
    throw new ProvisioningError("Invalid arguments.");
  }
  return {
    file,
    confirmed: given.has(confirmOption),
    allowSellersWithoutCustomers: given.has(allowOption),
  };
}

function sellerNotFoundMessage(lines: number[]) {
  const label = lines.length === 1 ? "Line" : "Lines";
  return `${label} ${lines.map(String).join(", ")}: seller_code not found in customers (run the ERP sync first, or use ${allowOption})`;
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
  if (
    header?.fields.length !== 3 ||
    header.fields.join(",") !== "email,role,seller_code" ||
    rows.length === 0
  ) {
    throw new Error("Invalid CSV");
  }
  const blocked = new Set(seedUsers.map(({ email }) => email.toLowerCase()));
  const seen = new Set<string>();
  const users: (z.output<typeof userSchema> & { line: number })[] = [];
  for (const { line, fields } of rows) {
    if (fields.length !== 3) throw new Error("Invalid CSV");
    const [email = "", role = "", sellerCode = ""] = fields;
    assertCleanText(line, { email, role, seller_code: sellerCode });
    const result = userSchema.safeParse({
      email: email.trim(),
      role,
      sellerCode: sellerCode.trim(),
    });
    if (!result.success) throw new Error("Invalid user");
    if (blocked.has(result.data.email)) throw new Error("Invalid seed email");
    if (seen.has(result.data.email)) throw new Error("Duplicate email");
    seen.add(result.data.email);
    users.push({ ...result.data, line });
  }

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
  const recovery = { staged: false, commitRequested: false };
  const report = { sellersWithoutCustomers: 0 };
  try {
    process.stdout.write(`Database host: ${target.hostname}\n`);
    const count = await db.$transaction(
      async (tx) => {
        // Serialize provisioning across hosts without modifying the schema.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1158080901)`;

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
          where: { email: { in: [...seen], mode: "insensitive" } },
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
    if (recovery.staged) await unlink(pending);
    if (error instanceof ProvisioningError) throw error;
    throw new ProvisioningError("Provisioning failed before commit.");
  } finally {
    await db.$disconnect();
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `${error instanceof ProvisioningError ? error.message : "Invalid or duplicate user input, or database configuration unavailable."}\n`,
  );
  process.exitCode = 1;
}
