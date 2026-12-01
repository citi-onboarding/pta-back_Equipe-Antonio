import { execFile, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import request from "supertest";

import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "vitest";

import { seedUsers } from "../../prisma/seed-users.js";
import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { loginResponseSchema } from "../modules/auth/auth.schemas.js";
import { parseEnvironment } from "../shared/config/env.js";
import { verifyPassword } from "../shared/security/password.js";

import { createApp } from "./create-app.js";

let postgres: TestPostgres;
let database: Database;
let directory: string;
let root: string;
const script = fileURLToPath(
  new URL("../../scripts/provision-users.ts", import.meta.url),
);
const args = ["--import", import.meta.resolve("tsx"), script];
const execute = promisify(execFile);

function options(nodeEnv = "test") {
  return {
    cwd: root,
    encoding: "utf8" as const,
    env: {
      ...process.env,
      NODE_ENV: nodeEnv,
      TRUST_PROXY_HOPS: "0",
      DATABASE_URL: postgres.url,
    },
  };
}

const syntheticCustomer = {
  companyName: "Synthetic Customer",
  cnpj: "00000000000191",
  city: "Recife",
  state: "PE",
  segment: "Synthetic",
  creditLimitCents: 0,
  registeredOn: new Date("2026-10-01T00:00:00Z"),
  status: "ATIVO" as const,
  erpUpdatedAt: new Date("2026-11-01T00:00:00Z"),
};

async function insertCustomer(erpCode: string, sellerCode: string) {
  await database.customer.create({
    data: { ...syntheticCustomer, erpCode, sellerCode },
  });
}

function readPasswords() {
  const [name, ...others] = readdirSync(directory).filter((candidate) =>
    /^provisioned-.*\.csv$/u.test(candidate),
  );
  assert(name);
  expect(others).toEqual([]);
  const lines = readFileSync(join(directory, name), "utf8").trim().split("\n");
  return new Map(
    lines.slice(1).map((line): [string, string] => {
      const [email = "", password = ""] = line.split(",");
      return [email, password];
    }),
  );
}

async function expectOnlyOwnPortfolio(
  email: string,
  password: string,
  own: string,
  other: string,
) {
  const api = request(
    createApp({
      database,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: postgres.url,
        LOG_LEVEL: "silent",
      }),
    }),
  );
  const login = await api
    .post("/api/v1/auth/login")
    .send({ email, password })
    .expect(200);
  const { token } = loginResponseSchema.parse(login.body);
  const getCustomer = (code: string) =>
    api
      .get("/api/v1/customers/" + code)
      .set("Authorization", "Bearer " + token);
  await getCustomer(own).expect(200);
  await getCustomer(other).expect(403);
  return getCustomer;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

beforeEach(async () => {
  await database.user.deleteMany();
  await database.customer.deleteMany();
  root = mkdtempSync(join(tmpdir(), "provision-users-test-"));
  directory = join(root, "secrets");
  mkdirSync(directory);
});

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

const nothingWritten = "1 error; nothing was written.";

it.each([
  [
    "invalid email",
    "not-an-email,MANAGER,",
    `Line 3: invalid email\n${nothingWritten}\n`,
  ],
  [
    "invalid role",
    "wrong@example.test,UNKNOWN,",
    `Line 3: invalid role\n${nothingWritten}\n`,
  ],
  [
    "extra seller code",
    "wrong@example.test,ADMIN,Wrong Seller",
    `Line 3: seller_code must be empty for ADMIN\n${nothingWritten}\n`,
  ],
  [
    "malformed quoted field",
    'wrong@example.test,SELLER,"Unclosed',
    "Invalid CSV at line 3: unclosed quote\n",
  ],
  [
    "quote inside an unquoted field",
    'wrong@example.test,SELLER,ab"c',
    "Invalid CSV at line 3: malformed quote\n",
  ],
  [
    "text after a closing quote",
    'wrong@example.test,SELLER,"ab"c',
    "Invalid CSV at line 3: malformed quote\n",
  ],
  [
    "invalid seller",
    "seller@example.test,SELLER,",
    `Line 3: SELLER requires seller_code\n${nothingWritten}\n`,
  ],
  [
    "seed email",
    "VENDEDOR.TESTE@DISTRILUX.COM,SELLER,Synthetic Seller",
    `Line 3: test seed email is not allowed\n${nothingWritten}\n`,
  ],
  [
    "duplicate email",
    "FIRST@example.test,FINANCE,",
    `Line 3: duplicate of line 2\n${nothingWritten}\n`,
  ],
  [
    "a missing column",
    "wrong@example.test,MANAGER",
    `Invalid CSV at line 3: expected 3 columns\n${nothingWritten}\n`,
  ],
  [
    "an extra column",
    "wrong@example.test,MANAGER,,extra",
    `Invalid CSV at line 3: expected 3 columns\n${nothingWritten}\n`,
  ],
])(
  "rejects an input containing %s before creating users",
  async (_case, invalid, expected) => {
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      `email,role,seller_code\nfirst@example.test,MANAGER,\n${invalid}\n`,
    );
    const result = spawnSync(process.execPath, [...args, csv], options());

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(expected);
    expect(readdirSync(directory)).toEqual(["users.csv"]);
    expect(await database.user.count()).toBe(0);
  },
);

it("refuses production without confirmation before creating any accounts", async () => {
  const csv = join(directory, "production.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\nproduction@example.test,MANAGER,\n",
  );
  const result = spawnSync(
    process.execPath,
    [...args, csv],
    options("production"),
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("Production requires --confirm-production.\n");
  expect(result.stdout).toBe("");
  expect(await database.user.count()).toBe(0);
});

it("creates distinct credentials and preserves users on a second run", async () => {
  const csv = join(directory, "valid.csv");
  writeFileSync(
    csv,
    '\uFEFFemail,role,seller_code\r\nAdmin@example.test,ADMIN,\r\nFinance@example.test,FINANCE,\r\nManager@example.test,MANAGER,\r\nseller@example.test,SELLER,"Síntese, Seller"\r\n',
  );
  await insertCustomer("OWN", "Síntese, Seller");
  await insertCustomer("OTHER", "Other Seller");
  const run = () => spawnSync(process.execPath, [...args, csv], options());
  const previousFiles = new Set(readdirSync(directory));
  const first = run();
  expect(first.status, first.stderr).toBe(0);
  const users = await database.user.findMany({ orderBy: { email: "asc" } });
  expect(
    users.map(({ email, role, sellerCode }) => ({ email, role, sellerCode })),
  ).toEqual([
    { email: "admin@example.test", role: "ADMIN", sellerCode: null },
    { email: "finance@example.test", role: "FINANCE", sellerCode: null },
    { email: "manager@example.test", role: "MANAGER", sellerCode: null },
    {
      email: "seller@example.test",
      role: "SELLER",
      sellerCode: "Síntese, Seller",
    },
  ]);
  const outputFiles = readdirSync(directory).filter(
    (name) => !previousFiles.has(name),
  );
  expect(outputFiles).toHaveLength(1);
  const [outputName] = outputFiles;
  assert(outputName);
  const credentialFile = join(directory, outputName);
  if (process.platform === "win32") {
    const acl = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference = 'Stop'; $acl = [IO.File]::GetAccessControl($env:TEST_CREDENTIAL_FILE); " +
          "$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])); " +
          "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
          "if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid) { exit 1 }",
      ],
      {
        env: { ...process.env, TEST_CREDENTIAL_FILE: credentialFile },
        encoding: "utf8",
      },
    );
    expect(acl.status).toBe(0);
  }
  const credentials = readFileSync(credentialFile, "utf8");
  const passwords = [
    ...credentials.matchAll(
      /(?:admin|finance|manager|seller)@example\.test,([^\r\n]+)/gu,
    ),
  ].map((match) => match[1]);
  expect(passwords).toHaveLength(4);
  expect(new Set(passwords).size).toBe(4);
  expect(new Set(users.map(({ passwordHash }) => passwordHash)).size).toBe(4);
  for (const [index, user] of users.entries()) {
    const password = passwords[index];
    assert(password);
    expect(password).toHaveLength(20);
    expect(await verifyPassword(password, user.passwordHash)).toBe(true);
    expect(first.stdout + first.stderr).not.toContain(password);
  }
  const sellerPassword = passwords[3];
  assert(sellerPassword);
  const getCustomer = await expectOnlyOwnPortfolio(
    "SELLER@example.test",
    sellerPassword,
    "OWN",
    "OTHER",
  );
  await database.customer.update({
    where: { erpCode: "OWN" },
    data: { sellerCode: "Other Seller" },
  });
  await getCustomer("OWN").expect(403);

  const second = run();
  expect(second.status, second.stderr).toBe(0);
  expect(await database.user.findMany({ orderBy: { email: "asc" } })).toEqual(
    users,
  );
  expect(
    readdirSync(directory).filter((name) => !previousFiles.has(name)),
  ).toEqual(outputFiles);
});

it("publishes one credential for concurrent requests and preserves sync history", async () => {
  await insertCustomer("SELLER", "Seller");
  const history = await database.syncRun.create({
    data: {
      kind: "erp_sync",
      result: "completed",
      startedAt: new Date("2026-11-01T00:00:00Z"),
    },
  });
  try {
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      "email,role,seller_code\nseller@example.test,SELLER,Seller\n",
    );
    const results = await Promise.all([
      execute(
        process.execPath,
        [...args, csv, "--confirm-production"],
        options("production"),
      ),
      execute(
        process.execPath,
        [...args, csv, "--confirm-production"],
        options("production"),
      ),
    ]);
    expect(
      results
        .map(({ stdout }) => /Created accounts: \d/u.exec(stdout)?.[0])
        .sort(),
    ).toEqual(["Created accounts: 0", "Created accounts: 1"]);
    expect(await database.user.count()).toBe(1);
    expect(
      readdirSync(directory).filter((name) => name !== "users.csv"),
    ).toHaveLength(1);
    expect(await database.syncRun.findMany()).toEqual([history]);
  } finally {
    await database.syncRun.delete({ where: { id: history.id } });
  }
});

it.each([
  ["empty input", "", "Invalid header. Expected: email,role,seller_code\n"],
  [
    "wrong header",
    "email,seller_code,role\nmanager@example.test,,MANAGER\n",
    "Invalid header. Expected: email,role,seller_code\n",
  ],
  [
    "semicolon separators",
    "email;role;seller_code\nmanager@example.test;MANAGER;\n",
    'Invalid CSV at line 1: use comma separators (save as "CSV UTF-8")\n',
  ],
  [
    "header-only input",
    "email,role,seller_code\n",
    "The CSV has no accounts.\n",
  ],
])("rejects %s without a write", async (_case, content, expected) => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, content);
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(expected);
  expect(result.stderr).not.toContain("manager@example.test");
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("rejects invalid flags and input outside the ignored directory", async () => {
  const csv = join(root, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const usage =
    "Usage: pnpm users:provision secrets/<file>.csv [--confirm-production] [--allow-seller-without-customers]\n";
  for (const [invocation, expected] of [
    [args, usage],
    [[...args, csv, "--unknown"], usage],
    [[...args, csv, "--confirm-production", "--confirm-production"], usage],
    [
      [...args, csv],
      "The input must be a regular file in the repository secrets directory.\n",
    ],
  ] as const) {
    const result = spawnSync(process.execPath, invocation, options());
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(expected);
    expect(result.stderr).not.toContain(csv);
  }
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual([]);
});

it("rejects a target whose connection options redirect the reported host", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const target = new URL(postgres.url);
  target.searchParams.set("host", target.hostname);
  target.hostname = "other.example.test";
  const settings = options();
  settings.env.DATABASE_URL = target.href;
  const result = spawnSync(process.execPath, [...args, csv], settings);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Invalid database target");
  expect(result.stdout).toBe("");
  expect(await database.user.count()).toBe(0);
});

it("fails before writing accounts if private output cannot be opened", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const existing = join(directory, "previous.csv");
  writeFileSync(existing, "existing artifact");
  const fault = join(root, "fail-staging.mjs");
  writeFileSync(
    fault,
    'import fs from "node:fs/promises";\n' +
      'import { syncBuiltinESMExports } from "node:module";\n' +
      "const open = fs.open;\n" +
      'fs.open = (path, ...args) => typeof path === "string" && path.endsWith(".csv.pending")\n' +
      '  ? Promise.reject(new Error("synthetic filesystem failure")) : open(path, ...args);\n' +
      "syncBuiltinESMExports();\n",
  );
  const result = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(fault).href, ...args, csv],
    options(),
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("failed before commit");
  expect(result.stderr).not.toContain("synthetic filesystem failure");
  expect(await database.user.count()).toBe(0);
  expect(readFileSync(existing, "utf8")).toBe("existing artifact");
  expect(readdirSync(directory).sort()).toEqual(["previous.csv", "users.csv"]);
});

it("retains the private password if credential publication fails after commit", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const fault = join(root, "fail-publication.mjs");
  writeFileSync(
    fault,
    'import fs from "node:fs/promises";\n' +
      'import { syncBuiltinESMExports } from "node:module";\n' +
      'fs.link = async () => { throw new Error("synthetic filesystem failure"); };\n' +
      "syncBuiltinESMExports();\n",
  );
  const result = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(fault).href, ...args, csv],
    options(),
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Reconciliation required");
  expect(result.stderr).not.toContain("synthetic filesystem failure");
  expect(result.stdout).not.toContain("Created accounts");
  const pending = readdirSync(directory).find((name) =>
    name.endsWith(".pending"),
  );
  assert(pending);
  expect(readdirSync(directory).sort()).toEqual([pending, "users.csv"].sort());
  const content = readFileSync(join(directory, pending), "utf8");
  const password = /manager@example\.test,([^\r\n]+)/u.exec(content)?.[1];
  assert(password);
  const user = await database.user.findUniqueOrThrow({
    where: { email: "manager@example.test" },
  });
  expect(await database.user.count()).toBe(1);
  expect(await verifyPassword(password, user.passwordHash)).toBe(true);
  expect(result.stdout + result.stderr).not.toContain(password);
});
it.each(["immediate", "deferred"] as const)(
  "handles a %s database rejection",
  async (timing) => {
    await database.$executeRawUnsafe(
      "CREATE FUNCTION reject_provision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$",
    );
    try {
      const trigger =
        timing === "immediate"
          ? "CREATE TRIGGER reject_provision BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION reject_provision()"
          : "CREATE CONSTRAINT TRIGGER reject_provision AFTER INSERT ON users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_provision()";
      await database.$executeRawUnsafe(trigger);
      const csv = join(directory, "users.csv");
      writeFileSync(
        csv,
        "email,role,seller_code\nmanager@example.test,MANAGER,\n",
      );
      const original = join(directory, "previous.csv");
      writeFileSync(original, "existing artifact");
      const result = spawnSync(process.execPath, [...args, csv], options());
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain("synthetic failure");
      expect(await database.user.count()).toBe(0);
      expect(readFileSync(original, "utf8")).toBe("existing artifact");
      const artifacts = readdirSync(directory).filter((name) =>
        name.startsWith("provisioned-"),
      );
      if (timing === "immediate") {
        expect(result.stderr).toContain("failed before commit");
        expect(artifacts).toHaveLength(0);
      } else {
        expect(result.stderr).toContain("Reconciliation required");
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0]).toMatch(/\.csv\.pending$/u);
        expect(
          spawnSync(process.execPath, [...args, csv], options()).stderr,
        ).toContain("Reconciliation required");
      }
    } finally {
      await database.$executeRawUnsafe(
        "DROP FUNCTION reject_provision() CASCADE",
      );
    }
  },
);

it("stores the email and the seller code trimmed and the seller sees only the own portfolio", async () => {
  await insertCustomer("OWN", "Synthetic Seller");
  await insertCustomer("OTHER", "Other Seller");
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    'email,role,seller_code\n Seller@Example.test ,SELLER," Synthetic Seller "\n',
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status, result.stderr).toBe(0);

  const user = await database.user.findUniqueOrThrow({
    where: { email: "seller@example.test" },
  });
  expect(user.sellerCode).toBe("Synthetic Seller");
  const password = readPasswords().get("seller@example.test");
  assert(password);
  await expectOnlyOwnPortfolio("seller@example.test", password, "OWN", "OTHER");
});

it.each([
  [
    "a file saved as ANSI",
    Buffer.from(
      "email,role,seller_code\nseller@example.test,SELLER,Jos\xe9\n",
      "latin1",
    ),
  ],
  [
    "a replacement character in the email",
    "email,role,seller_code\nseller�@example.test,MANAGER,\n",
  ],
  [
    "a control character in the seller code",
    "email,role,seller_code\nseller@example.test,SELLER,Jos\u0007\n",
  ],
])("refuses %s without writing anything", async (_case, content) => {
  await insertCustomer("OWN", "José");
  const csv = join(directory, "users.csv");
  writeFileSync(csv, content);
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("invalid characters");
  expect(result.stderr).toContain("CSV UTF-8");
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("refuses seller codes that no customer has, names the lines, and accepts them with the option", async () => {
  await insertCustomer("KNOWN", "Known Seller");
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\n" +
      "ok@example.test,SELLER,Known Seller\n" +
      "first@example.test,SELLER,Missing One\n" +
      "manager@example.test,MANAGER,\n" +
      "second@example.test,SELLER,Missing Two\n",
  );

  const refused = spawnSync(process.execPath, [...args, csv], options());
  expect(refused.status).toBe(1);
  expect(refused.stderr).toBe(
    "Lines 3, 5: seller_code not found in customers (run the ERP sync first, or use --allow-seller-without-customers)\n2 errors; nothing was written.\n",
  );
  for (const leaked of ["Missing One", "Missing Two", "first@example.test"]) {
    expect(refused.stdout + refused.stderr).not.toContain(leaked);
  }
  // The host is the only part of the connection that is shown.
  expect(refused.stdout).toBe(
    `Database host: ${new URL(postgres.url).hostname}\n`,
  );
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);

  const allowed = spawnSync(
    process.execPath,
    [...args, csv, "--allow-seller-without-customers"],
    options(),
  );
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(allowed.stdout).toContain("Sellers without customers: 2");
  expect(allowed.stdout).toContain("Created accounts: 4");
  expect(await database.user.count()).toBe(4);
});

it.each([[[]], [["--allow-seller-without-customers"]]])(
  "refuses a new seller when no customer is stored, with options %j",
  async (extra) => {
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      "email,role,seller_code\nseller@example.test,SELLER,Any\n",
    );
    const result = spawnSync(
      process.execPath,
      [...args, csv, ...extra],
      options(),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "No customers in the target database. Run the initial ERP sync first.",
    );
    expect(await database.user.count()).toBe(0);
    expect(readdirSync(directory)).toEqual(["users.csv"]);
  },
);

it("does not need customers to repeat accounts or to add accounts that are not sellers", async () => {
  await insertCustomer("OWN", "Known Seller");
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\nseller@example.test,SELLER,Known Seller\n",
  );
  expect(spawnSync(process.execPath, [...args, csv], options()).status).toBe(0);
  await database.customer.deleteMany();

  writeFileSync(
    csv,
    "email,role,seller_code\nseller@example.test,SELLER,Known Seller\nmanager@example.test,MANAGER,\n",
  );
  const again = spawnSync(process.execPath, [...args, csv], options());
  expect(again.status, again.stderr).toBe(0);
  expect(again.stdout).toContain("Created accounts: 1");
  expect(await database.user.count()).toBe(2);
});

it("compares the seller code exactly, without Unicode normalization", async () => {
  const decomposed = "José";
  await insertCustomer("COMPOSED", "José");
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    `email,role,seller_code\nseller@example.test,SELLER,${decomposed}\n`,
  );
  const refused = spawnSync(process.execPath, [...args, csv], options());
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("seller_code not found in customers");
  expect(await database.user.count()).toBe(0);

  await insertCustomer("DECOMPOSED", decomposed);
  const accepted = spawnSync(process.execPath, [...args, csv], options());
  expect(accepted.status, accepted.stderr).toBe(0);
  const user = await database.user.findUniqueOrThrow({
    where: { email: "seller@example.test" },
  });
  expect(user.sellerCode).toBe(decomposed);
});

it("accepts the new option in any order, never in place of the production confirmation", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const allow = "--allow-seller-without-customers";
  const confirm = "--confirm-production";

  const withoutConfirmation = spawnSync(
    process.execPath,
    [...args, csv, allow],
    options("production"),
  );
  expect(withoutConfirmation.status).toBe(1);
  expect(withoutConfirmation.stderr).toBe(
    "Production requires --confirm-production.\n",
  );
  expect(withoutConfirmation.stdout).toBe("");
  expect(await database.user.count()).toBe(0);

  for (const invocation of [
    [csv, allow, allow],
    [csv, confirm, allow, allow],
    [csv, allow, confirm, "--unknown"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [...args, ...invocation],
      options("production"),
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }
  expect(await database.user.count()).toBe(0);

  for (const invocation of [
    [csv, confirm, allow],
    [csv, allow, confirm],
  ]) {
    const result = spawnSync(
      process.execPath,
      [...args, ...invocation],
      options("production"),
    );
    expect(result.status, result.stderr).toBe(0);
  }
  expect(await database.user.count()).toBe(1);
});

it("refuses to run when a test seed account is in the target database, even if nobody new would be created", async () => {
  // The database stores emails in lowercase, while one seed email is written
  // with capitals: the comparison must ignore letter case.
  const seed = seedUsers.find(({ email }) => email !== email.toLowerCase());
  assert(seed);
  const refusal = "Test seed accounts exist in the target database.";
  const csv = join(directory, "users.csv");
  const run = () => spawnSync(process.execPath, [...args, csv], options());
  await database.user.create({
    data: {
      email: seed.email.toLowerCase(),
      role: seed.role,
      sellerCode: seed.sellerCode,
      passwordHash: "synthetic-hash",
    },
  });

  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const first = run();
  expect(first.status).toBe(1);
  expect(first.stderr).toContain(refusal);
  expect(await database.user.count()).toBe(1);
  expect(readdirSync(directory)).toEqual(["users.csv"]);

  // The only listed account already exists, so nothing new would be created.
  await database.user.create({
    data: {
      email: "manager@example.test",
      role: "MANAGER",
      sellerCode: null,
      passwordHash: "synthetic-hash",
    },
  });
  const second = run();
  expect(second.status).toBe(1);
  expect(second.stderr).toContain(refusal);
  expect(await database.user.count()).toBe(2);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("reports every record problem in one run, in file order", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\n" +
      "ok@example.test,MANAGER,\n" +
      "not-an-email,MANAGER,\n" +
      "two@example.test,UNKNOWN,\n" +
      "three@example.test,SELLER,\n" +
      "OK@example.test,FINANCE,\n" +
      "vendedor.teste@distrilux.com,SELLER,Any\n" +
      "only,two\n" +
      "bad@example.test,MANAGER,�\n",
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    [
      "Line 3: invalid email",
      "Line 4: invalid role",
      "Line 5: SELLER requires seller_code",
      "Line 6: duplicate of line 2",
      "Line 7: test seed email is not allowed",
      "Invalid CSV at line 8: expected 3 columns",
      'Line 9: invalid characters in seller_code (save as "CSV UTF-8")',
      "7 errors; nothing was written.",
      "",
    ].join("\n"),
  );
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("shows the first 20 problems and counts the rest", async () => {
  const csv = join(directory, "users.csv");
  const rows = Array.from(
    { length: 25 },
    (_, index) => `bad-${String(index)},MANAGER,`,
  );
  writeFileSync(csv, `email,role,seller_code\n${rows.join("\n")}\n`);
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    [
      ...Array.from(
        { length: 20 },
        (_, index) => `Line ${String(index + 2)}: invalid email`,
      ),
      "... and 5 more",
      "25 errors; nothing was written.",
      "",
    ].join("\n"),
  );
  expect(await database.user.count()).toBe(0);
});

it("shows the first 20 lines of the sellers that no customer has and counts the rest", async () => {
  await insertCustomer("KNOWN", "Known Seller");
  const csv = join(directory, "users.csv");
  const rows = Array.from(
    { length: 25 },
    (_, index) =>
      `s${String(index)}@example.test,SELLER,Missing ${String(index)}`,
  );
  writeFileSync(csv, `email,role,seller_code\n${rows.join("\n")}\n`);
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  const shown = Array.from({ length: 20 }, (_, index) => index + 2).join(", ");
  expect(result.stderr).toBe(
    `Lines ${shown} and 5 more: seller_code not found in customers (run the ERP sync first, or use --allow-seller-without-customers)\n25 errors; nothing was written.\n`,
  );
  expect(result.stdout + result.stderr).not.toContain("Missing");
  expect(await database.user.count()).toBe(0);
});

it.each([
  ["a tab", "\u0009"],
  ["a NUL", "\u0000"],
  ["a C1 control character", "\u0085"],
])("refuses %s in a field", async (_name, character) => {
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    `email,role,seller_code\nseller@example.test,SELLER,Jos${character}e\n`,
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    'Line 2: invalid characters in seller_code (save as "CSV UTF-8")\n1 error; nothing was written.\n',
  );
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("counts a lone CR and a lone LF inside quotes as line breaks", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\n" + // line 1
      'a@example.test,SELLER,"x\ry"\n' + // lines 2 and 3
      "first-bad,MANAGER,\n" + // line 4
      'b@example.test,SELLER,"x\ny"\n' + // lines 5 and 6
      "second-bad,MANAGER,\n", // line 7
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    [
      'Line 2: invalid characters in seller_code (save as "CSV UTF-8")',
      "Line 4: invalid email",
      'Line 5: invalid characters in seller_code (save as "CSV UTF-8")',
      "Line 7: invalid email",
      "4 errors; nothing was written.",
      "",
    ].join("\n"),
  );
  expect(await database.user.count()).toBe(0);
});

it("does not let the option skip the seed account check or the pending file check", async () => {
  const allow = "--allow-seller-without-customers";
  await insertCustomer("KNOWN", "Known Seller");
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\nseller@example.test,SELLER,No Customers\n",
  );

  const [seed] = seedUsers;
  assert(seed);
  await database.user.create({
    data: {
      email: seed.email.toLowerCase(),
      role: seed.role,
      sellerCode: seed.sellerCode,
      passwordHash: "synthetic-hash",
    },
  });
  const withSeed = spawnSync(
    process.execPath,
    [...args, csv, allow],
    options(),
  );
  expect(withSeed.status).toBe(1);
  expect(withSeed.stderr).toBe(
    "Test seed accounts exist in the target database.\n",
  );
  expect(await database.user.count()).toBe(1);
  await database.user.deleteMany();

  const pending = join(directory, "provisioned-earlier.csv.pending");
  writeFileSync(pending, "");
  const withPending = spawnSync(
    process.execPath,
    [...args, csv, allow],
    options(),
  );
  expect(withPending.status).toBe(1);
  expect(withPending.stderr).toBe(
    "Reconciliation required before retrying. Check pending credential files.\n",
  );
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory).sort()).toEqual([
    "provisioned-earlier.csv.pending",
    "users.csv",
  ]);
});

it("numbers lines in the file: every kind of break, empty lines and breaks inside quotes", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\r\n" + // line 1
      "ok@example.test,MANAGER,\r\n" + // line 2
      "\r\n" + // line 3, empty
      'broken@example.test,SELLER,"two\r\nlines"\r\n' + // lines 4 and 5
      "not-an-email,MANAGER,\r\n" + // line 6
      "\n" + // line 7, empty
      "x@example.test,UNKNOWN,\r" + // line 8, ends with a lone CR
      "bad,MANAGER,", // line 9, no final break
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    [
      'Line 4: invalid characters in seller_code (save as "CSV UTF-8")',
      "Line 6: invalid email",
      "Line 8: invalid role",
      "Line 9: invalid email",
      "4 errors; nothing was written.",
      "",
    ].join("\n"),
  );
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it.each([
  [
    "a closed port",
    (url: URL) => {
      url.port = "1";
    },
  ],
  [
    "a wrong password",
    (url: URL) => {
      url.password = "not-the-password";
    },
  ],
])(
  "reports only an error code when the database fails with %s",
  async (_case, change) => {
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      "email,role,seller_code\nmanager@example.test,MANAGER,\n",
    );
    const target = new URL(postgres.url);
    change(target);
    const settings = options();
    settings.env.DATABASE_URL = target.href;
    const result = spawnSync(process.execPath, [...args, csv], settings);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /^Database unavailable \(code [A-Z0-9_]{2,40}\)\n$/u,
    );
    expect(result.stdout + result.stderr).not.toMatch(
      /postgres|not-the-password/iu,
    );
    expect(result.stderr).not.toMatch(/\d+\.\d+\.\d+\.\d+|localhost/iu);
    expect(await database.user.count()).toBe(0);
    expect(readdirSync(directory)).toEqual(["users.csv"]);
  },
);

it("reports an unexpected error without details, only when nothing was written", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const env: NodeJS.ProcessEnv = { ...options().env };
  delete env.DATABASE_URL;
  const result = spawnSync(process.execPath, [...args, csv], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    "Provisioning failed (unexpected error). Nothing was written.\n",
  );
  expect(result.stdout).toBe("");
  expect(await database.user.count()).toBe(0);
});

const leakable = [
  "leak-one@example.test",
  "leak-two@example.test",
  "Leak Seller One",
  "Leak Seller Two",
];

it.each([
  [
    "a role that does not exist",
    "none",
    "leak-one@example.test,UNKNOWN,Leak Seller One\n",
  ],
  [
    "a duplicate email",
    "none",
    "leak-one@example.test,MANAGER,\nLEAK-ONE@example.test,MANAGER,\n",
  ],
  [
    "a control character",
    "none",
    "leak-one@example.test,SELLER,Leak\u0007 Seller One\n",
  ],
  [
    "sellers that no customer has",
    "customer",
    "leak-one@example.test,SELLER,Leak Seller One\nleak-two@example.test,SELLER,Leak Seller Two\n",
  ],
  [
    "no customers in the database",
    "none",
    "leak-one@example.test,SELLER,Leak Seller One\n",
  ],
  [
    "a seed account in the database",
    "seed",
    "leak-one@example.test,MANAGER,\n",
  ],
])(
  "keeps cell values and connection details out of the output for %s",
  async (_case, setup, rows) => {
    if (setup === "customer") await insertCustomer("OTHER", "Someone Else");
    if (setup === "seed") {
      const [seed] = seedUsers;
      assert(seed);
      await database.user.create({
        data: {
          email: seed.email.toLowerCase(),
          role: seed.role,
          sellerCode: seed.sellerCode,
          passwordHash: "synthetic-hash",
        },
      });
    }
    const csv = join(directory, "users.csv");
    writeFileSync(csv, `email,role,seller_code\n${rows}`);
    const result = spawnSync(process.execPath, [...args, csv], options());
    expect(result.status).toBe(1);
    const output = result.stdout + result.stderr;
    for (const value of leakable) expect(output).not.toContain(value);
    // The test database user and password are both "postgres".
    expect(output).not.toMatch(/postgres/iu);
  },
);

it("ignores empty lines between records and at the end of the file", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(
    csv,
    "email,role,seller_code\n\nfirst@example.test,MANAGER,\n\n\nsecond@example.test,FINANCE,\n\n\n",
  );
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Created accounts: 2");
  expect(await database.user.count()).toBe(2);
});

it("keeps the original failure when removing the staged file also fails", async () => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  const fault = join(root, "fail-cleanup.mjs");
  writeFileSync(
    fault,
    'import fs from "node:fs/promises";\n' +
      'import { syncBuiltinESMExports } from "node:module";\n' +
      "const open = fs.open;\n" +
      "const unlink = fs.unlink;\n" +
      'const staged = (path) => typeof path === "string" && path.endsWith(".csv.pending");\n' +
      'fs.open = (path, flags, ...rest) => staged(path) && flags === "r+"\n' +
      '  ? Promise.reject(new Error("synthetic open failure")) : open(path, flags, ...rest);\n' +
      "fs.unlink = (path, ...rest) => staged(path)\n" +
      '  ? Promise.reject(new Error("synthetic cleanup failure")) : unlink(path, ...rest);\n' +
      "syncBuiltinESMExports();\n",
  );
  const result = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(fault).href, ...args, csv],
    options(),
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    "Private credential output could not be prepared.\n",
  );
  expect(result.stdout + result.stderr).not.toContain("synthetic");
  expect(await database.user.count()).toBe(0);
  // The cleanup failed, so the staged file stays: it must hold no password.
  const [leftover] = readdirSync(directory).filter((name) =>
    name.endsWith(".csv.pending"),
  );
  assert(leftover);
  expect(readFileSync(join(directory, leftover), "utf8")).toBe("");
});

it("keeps the database failure when removing the staged file fails after the rejection", async () => {
  await database.$executeRawUnsafe(
    "CREATE FUNCTION reject_provision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$",
  );
  try {
    await database.$executeRawUnsafe(
      "CREATE TRIGGER reject_provision BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION reject_provision()",
    );
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      "email,role,seller_code\nmanager@example.test,MANAGER,\n",
    );
    const fault = join(root, "fail-cleanup-after-rejection.mjs");
    writeFileSync(
      fault,
      'import fs from "node:fs/promises";\n' +
        'import { syncBuiltinESMExports } from "node:module";\n' +
        "const unlink = fs.unlink;\n" +
        'const staged = (path) => typeof path === "string" && path.endsWith(".csv.pending");\n' +
        "fs.unlink = (path, ...rest) => staged(path)\n" +
        '  ? Promise.reject(new Error("synthetic cleanup failure")) : unlink(path, ...rest);\n' +
        "syncBuiltinESMExports();\n",
    );
    const result = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(fault).href, ...args, csv],
      options(),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("Provisioning failed before commit.\n");
    expect(result.stdout + result.stderr).not.toContain("synthetic");
    expect(await database.user.count()).toBe(0);
  } finally {
    await database.$executeRawUnsafe(
      "DROP FUNCTION reject_provision() CASCADE",
    );
  }
});
