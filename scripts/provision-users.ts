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

function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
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
      }
    } else if (character === '"') {
      if (field !== "" || closedQuote) throw new Error("Invalid CSV");
      quoted = true;
    } else if (character === "," || character === "\n" || character === "\r") {
      row.push(field);
      field = "";
      closedQuote = false;
      if (character !== ",") {
        if (character === "\r" && text[index + 1] === "\n") index += 1;
        rows.push(row);
        row = [];
      }
    } else {
      if (closedQuote) throw new Error("Invalid CSV");
      field += character;
    }
  }
  if (quoted) throw new Error("Invalid CSV");
  if (field !== "" || row.length > 0 || closedQuote) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const userSchema = z
  .object({
    email: z.email().transform((email) => email.toLowerCase()),
    role: z.enum(Role),
    sellerCode: z.string(),
  })
  .refine(({ role, sellerCode }) =>
    role === Role.SELLER ? sellerCode.trim().length > 0 : sellerCode === "",
  );

async function main() {
  const [file, ...extra] = process.argv.slice(2);
  if (
    !file ||
    extra.length > 1 ||
    (extra.length === 1 && extra[0] !== "--confirm-production")
  ) {
    throw new ProvisioningError("Invalid arguments.");
  }
  if (
    process.env.NODE_ENV === "production" &&
    extra[0] !== "--confirm-production"
  ) {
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
    header?.length !== 3 ||
    header.join(",") !== "email,role,seller_code" ||
    rows.length === 0
  ) {
    throw new Error("Invalid CSV");
  }
  const blocked = new Set(seedUsers.map(({ email }) => email.toLowerCase()));
  const seen = new Set<string>();
  const users: z.output<typeof userSchema>[] = [];
  for (const row of rows) {
    if (row.length !== 3) throw new Error("Invalid CSV");
    const result = userSchema.safeParse({
      email: row[0],
      role: row[1],
      sellerCode: row[2],
    });
    if (!result.success) throw new Error("Invalid user");
    if (blocked.has(result.data.email)) throw new Error("Invalid seed email");
    if (seen.has(result.data.email)) throw new Error("Duplicate email");
    seen.add(result.data.email);
    users.push(result.data);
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
  try {
    process.stdout.write(`Database host: ${target.hostname}\n`);
    const count = await db.$transaction(
      async (tx) => {
        // Serialize provisioning across hosts without modifying the schema.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1158080901)`;
        const existing = await tx.user.findMany({
          where: { email: { in: [...seen], mode: "insensitive" } },
          select: { email: true },
        });
        const stored = new Set(
          existing.map(({ email }) => email.toLowerCase()),
        );
        const newUsers = users.filter(({ email }) => !stored.has(email));
        if (newUsers.length === 0) return 0;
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
