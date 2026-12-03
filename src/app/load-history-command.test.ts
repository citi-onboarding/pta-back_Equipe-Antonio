import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  readPreparedGeneration,
  runHistoryLoadCommand,
} from "./load-history-command.js";
import type { Database } from "../shared/database/create-database.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function fixture(
  overrides: Record<string, string> = {},
  receivableSource = "receivables.csv",
) {
  const root = await mkdtemp(join(tmpdir(), "s210-history-"));
  roots.push(root);
  const history = join(root, "history");
  const files: Record<string, string> = {
    "orders.csv":
      "order_number,ordered_on,customer_code,seller_code,cancelled\n1001,2025-02-03,C0001,V01,False\n",
    "items.csv": `source_file,source_line,order_number,product_code,quantity,unit,unit_price_cents,total_cents,identity_digest\norders.xlsx,5,1001,P00001,2,UN,1234,2468,${"a".repeat(64)}\n`,
    "receivables.csv":
      "number,customer_code,order_number,installment,amount_cents,issued_on,due_on,paid_on,status,source_file,source_line\n901001,C0001,1001,1/1,2468,2026-09-30,2026-10-30,2026-10-30,PAGO,receivables.csv,2\n",
    "issues.csv":
      "source_file,source_line,action,reason\ncustomers.xlsx,2,loaded,accepted\norders.xlsx,5,loaded,accepted\nreceivables.csv,2,loaded,accepted\nreceivables.csv,3,discarded,erp_cutoff\n",
    "counts.csv":
      "source_file,read,loaded,discarded,pending,corrected\ncustomers.xlsx,1,1,0,0,0\norders.xlsx,1,1,0,0,0\nreceivables.csv,2,1,1,0,0\n",
  };
  Object.assign(files, overrides);
  if (receivableSource !== "receivables.csv") {
    for (const name of Object.keys(files)) {
      const contents = files[name];
      if (contents === undefined) throw new Error("Synthetic CSV missing");
      files[name] = contents.replaceAll("receivables.csv", receivableSource);
    }
  }
  const sourceFiles = ["customers.xlsx", "orders.xlsx", receivableSource];
  const sources = [];
  for (const name of sourceFiles) {
    const path = join(root, name);
    const contents = `synthetic ${name}`;
    await writeFile(path, contents);
    sources.push({ path, name, sha256: hash(contents) });
  }
  const snapshotPath = join(root, "snapshot.json");
  const snapshotContents = JSON.stringify({
    customers: [["C0001", "Synthetic Electric", "12345678000190", "V01"]],
    products: [["P00001", "Synthetic Cable", "UN"]],
  });
  await writeFile(snapshotPath, snapshotContents);
  const payload = {
    version: 1,
    sources,
    snapshot: { path: snapshotPath, sha256: hash(snapshotContents) },
    files: Object.fromEntries(
      Object.entries(files).map(([name, contents]) => [name, hash(contents)]),
    ),
  };
  const generation = hash(canonical(payload));
  const generationPath = join(history, "generations", generation);
  await mkdir(generationPath, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    await writeFile(join(generationPath, name), contents);
  }
  await writeFile(
    join(generationPath, "manifest.json"),
    JSON.stringify({ generation, ...payload }),
  );
  await writeFile(
    join(history, "current.json"),
    JSON.stringify({ generation }),
  );
  return { root, generationPath, generation };
}

it("validates the complete generation before exposing rows", async () => {
  const { root, generation } = await fixture();

  const prepared = await readPreparedGeneration(root);

  expect(prepared).toMatchObject({
    generationDigest: generation,
    orders: [{ orderNumber: "1001", customerCode: "C0001" }],
    items: [{ productCode: "P00001", quantity: 2, totalCents: 2468 }],
    receivables: [{ number: 901001, status: "PAGO" }],
  });
});

it("rejects a changed source before accepting a generation", async () => {
  const { root } = await fixture();
  await writeFile(join(root, "orders.xlsx"), "changed source");

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("dry run reports safe totals without a database", async () => {
  const { root } = await fixture();
  const lines: string[] = [];

  const exitCode = await runHistoryLoadCommand({
    privateRoot: root,
    dryRun: true,
    production: false,
    confirmProduction: false,
    write: (line) => lines.push(line),
  });

  expect(exitCode).toBe(0);
  expect(lines.join("\n")).toContain("customers.xlsx: read 1, loaded 1");
  expect(lines).toContain("receivables.csv: discarded/erp_cutoff 1");
  expect(lines.join("\n")).not.toContain(root);
});

it("production write refuses missing confirmation before opening the database", async () => {
  const { root } = await fixture();
  const lines: string[] = [];

  const exitCode = await runHistoryLoadCommand({
    privateRoot: root,
    dryRun: false,
    production: true,
    confirmProduction: false,
    write: (line) => lines.push(line),
  });

  expect(exitCode).toBe(1);
  expect(lines).toEqual(["Production confirmation required."]);
});

it("rejects two final outcomes for one source line even when totals balance", async () => {
  const { root } = await fixture({
    "issues.csv":
      "source_file,source_line,action,reason\ncustomers.xlsx,2,loaded,accepted\norders.xlsx,5,loaded,accepted\norders.xlsx,5,discarded,duplicate_item\nreceivables.csv,2,loaded,accepted\nreceivables.csv,3,discarded,erp_cutoff\n",
    "counts.csv":
      "source_file,read,loaded,discarded,pending,corrected\ncustomers.xlsx,1,1,0,0,0\norders.xlsx,2,1,1,0,0\nreceivables.csv,2,1,1,0,0\n",
  });

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("rejects an item whose order is absent from the prepared set", async () => {
  const { root } = await fixture({
    "items.csv": `source_file,source_line,order_number,product_code,quantity,unit,unit_price_cents,total_cents,identity_digest\norders.xlsx,5,missing,P00001,2,UN,1234,2468,${"a".repeat(64)}\n`,
  });

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("rejects an accepted product missing from the pinned ERP snapshot", async () => {
  const { root } = await fixture({
    "items.csv": `source_file,source_line,order_number,product_code,quantity,unit,unit_price_cents,total_cents,identity_digest\norders.xlsx,5,1001,P99999,2,UN,1234,2468,${"a".repeat(64)}\n`,
  });

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("rejects a missing prepared file and an unexpected header", async () => {
  const missing = await fixture();
  await rm(join(missing.generationPath, "orders.csv"));
  await expect(readPreparedGeneration(missing.root)).rejects.toThrow(
    "Invalid prepared generation",
  );

  const wrongHeader = await fixture({
    "orders.csv":
      "wrong,ordered_on,customer_code,seller_code,cancelled\n1001,2025-02-03,C0001,V01,False\n",
  });
  await expect(readPreparedGeneration(wrongHeader.root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("rejects duplicate natural keys before a database opens", async () => {
  const { root } = await fixture({
    "orders.csv":
      "order_number,ordered_on,customer_code,seller_code,cancelled\n1001,2025-02-03,C0001,V01,False\n1001,2025-02-03,C0001,V01,False\n",
  });

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("rejects a changed ERP snapshot before accepting a generation", async () => {
  const { root } = await fixture();
  await writeFile(join(root, "snapshot.json"), "changed ERP snapshot");

  await expect(readPreparedGeneration(root)).rejects.toThrow(
    "Invalid prepared generation",
  );
});

it("displays only the database hostname for a guarded write attempt", async () => {
  const { root } = await fixture();
  const lines: string[] = [];
  const database = {
    syncRun: {
      create: () => Promise.reject(new Error("private detail")),
    },
  } as unknown as Database;

  const result = await runHistoryLoadCommand({
    privateRoot: root,
    dryRun: false,
    production: true,
    confirmProduction: true,
    database,
    databaseUrl:
      "postgresql://private-user:private-password@db.example.test/portal",
    write: (line) => lines.push(line),
  });

  expect(result).toBe(1);
  expect(lines).toContain("Database host: db.example.test");
  expect(lines.join("\n")).not.toContain("private-user");
  expect(lines.join("\n")).not.toContain("private-password");
  expect(lines.join("\n")).not.toContain("private detail");
});

it("prints only the database error code when a write fails", async () => {
  const { root } = await fixture();
  const lines: string[] = [];
  const database = {
    syncRun: {
      create: () => Promise.resolve({ id: 1 }),
      update: () => Promise.resolve({}),
    },
    $transaction: () =>
      Promise.reject(
        Object.assign(new Error("private transaction detail"), {
          code: "P2028",
        }),
      ),
  } as unknown as Database;

  const result = await runHistoryLoadCommand({
    privateRoot: root,
    dryRun: false,
    production: false,
    confirmProduction: false,
    database,
    databaseUrl: "postgresql://user:secret@127.0.0.1:55432/portal",
    write: (line) => lines.push(line),
  });

  expect(result).toBe(1);
  expect(lines).toContain("Database error code: P2028");
  expect(lines).toContain("History load failed.");
  expect(lines.join("\n")).not.toContain("private transaction detail");
});

it("matches count rows by source name when CSV rows are alphabetically reordered", async () => {
  const { root } = await fixture(
    {
      "orders.csv":
        "order_number,ordered_on,customer_code,seller_code,cancelled\n1001,2025-02-03,C0001,V01,False\n1002,2025-02-03,C0001,V01,False\n",
      "items.csv": `source_file,source_line,order_number,product_code,quantity,unit,unit_price_cents,total_cents,identity_digest\norders.xlsx,5,1001,P00001,2,UN,1234,2468,${"a".repeat(64)}\norders.xlsx,6,1002,P00001,2,UN,1234,2468,${"b".repeat(64)}\n`,
      "issues.csv":
        "source_file,source_line,action,reason\ncustomers.xlsx,2,loaded,accepted\norders.xlsx,5,loaded,accepted\norders.xlsx,6,loaded,accepted\nreceivables.csv,2,loaded,accepted\nreceivables.csv,3,discarded,erp_cutoff\n",
      "counts.csv":
        "source_file,read,loaded,discarded,pending,corrected\nreceivables.csv,2,1,1,0,0\ncustomers.xlsx,1,1,0,0,0\norders.xlsx,2,2,0,0,0\n",
    },
    "aaa-receivables.csv",
  );

  await expect(readPreparedGeneration(root)).resolves.toMatchObject({
    items: [{ orderNumber: "1001" }, { orderNumber: "1002" }],
  });
});
