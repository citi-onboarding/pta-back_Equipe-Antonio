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

it.each([
  ["invalid email", "not-an-email,MANAGER,"],
  ["invalid role", "wrong@example.test,UNKNOWN,"],
  ["extra seller code", "wrong@example.test,ADMIN,Wrong Seller"],
  ["malformed quoted field", 'wrong@example.test,SELLER,"Unclosed'],
  ["invalid seller", "seller@example.test,SELLER,"],
  ["seed email", "VENDEDOR.TESTE@DISTRILUX.COM,SELLER,Synthetic Seller"],
  ["duplicate email", "FIRST@example.test,FINANCE,"],
])(
  "rejects an input containing %s before creating users",
  async (_case, invalid) => {
    const csv = join(directory, "users.csv");
    writeFileSync(
      csv,
      `email,role,seller_code\nfirst@example.test,MANAGER,\n${invalid}\n`,
    );
    const result = spawnSync(process.execPath, [...args, csv], options());

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/invalid|duplicate|seed/iu);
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
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/confirm-production/iu);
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
  ["empty input", ""],
  ["wrong header", "email,seller_code,role\nmanager@example.test,,MANAGER\n"],
  ["header-only input", "email,role,seller_code\n"],
])("rejects %s without a write", async (_case, content) => {
  const csv = join(directory, "users.csv");
  writeFileSync(csv, content);
  const result = spawnSync(process.execPath, [...args, csv], options());
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).not.toContain("manager@example.test");
  expect(await database.user.count()).toBe(0);
  expect(readdirSync(directory)).toEqual(["users.csv"]);
});

it("rejects invalid flags and input outside the ignored directory", async () => {
  const csv = join(root, "users.csv");
  writeFileSync(csv, "email,role,seller_code\nmanager@example.test,MANAGER,\n");
  for (const invocation of [
    args,
    [...args, csv, "--unknown"],
    [...args, csv],
  ]) {
    const result = spawnSync(process.execPath, invocation, options());
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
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
  expect(refused.stderr).toContain(
    "Lines 3, 5: seller_code not found in customers (run the ERP sync first, or use --allow-seller-without-customers)",
  );
  for (const leaked of ["Missing One", "Missing Two", "first@example.test"]) {
    expect(refused.stdout + refused.stderr).not.toContain(leaked);
  }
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
  expect(withoutConfirmation.stderr).toContain("--confirm-production");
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
