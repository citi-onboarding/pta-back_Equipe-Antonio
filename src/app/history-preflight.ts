import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import { z } from "zod";

const FIELDS = {
  "orders.csv": [
    "order_number",
    "ordered_on",
    "customer_code",
    "seller_code",
    "cancelled",
  ],
  "items.csv": [
    "source_file",
    "source_line",
    "order_number",
    "product_code",
    "quantity",
    "unit",
    "unit_price_cents",
    "total_cents",
    "identity_digest",
  ],
  "receivables.csv": [
    "number",
    "customer_code",
    "order_number",
    "installment",
    "amount_cents",
    "issued_on",
    "due_on",
    "paid_on",
    "status",
    "source_file",
    "source_line",
  ],
  "issues.csv": ["source_file", "source_line", "action", "reason"],
  "counts.csv": [
    "source_file",
    "read",
    "loaded",
    "discarded",
    "pending",
    "corrected",
  ],
} as const;
type CsvRow = Record<(typeof FIELDS)[keyof typeof FIELDS][number], string>;
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const nonempty = z.string().min(1);
const integerText = z.string().regex(/^(0|[1-9]\d*)$/);
const sourceSchema = z.strictObject({
  path: nonempty,
  name: nonempty,
  sha256: digestSchema,
});
const digestPathSchema = z.strictObject({
  path: nonempty,
  sha256: digestSchema,
});
const pointerSchema = z.strictObject({ generation: digestSchema });
const manifestSchema = z.strictObject({
  generation: digestSchema,
  version: z.literal(1),
  sources: z.array(sourceSchema).length(3),
  snapshot: digestPathSchema,
  files: z.strictObject({
    "orders.csv": digestSchema,
    "items.csv": digestSchema,
    "receivables.csv": digestSchema,
    "issues.csv": digestSchema,
    "counts.csv": digestSchema,
  }),
  seller_mapping: digestPathSchema.optional(),
});
const erpSnapshotSchema = z.strictObject({
  customers: z
    .array(z.tuple([nonempty, z.string(), z.string(), z.string()]))
    .min(1),
  products: z.array(z.tuple([nonempty, z.string(), z.string()])).min(1),
});
const csvRowSchemas = {
  "orders.csv": z.strictObject({
    order_number: nonempty,
    ordered_on: z.iso.date(),
    customer_code: nonempty,
    seller_code: nonempty,
    cancelled: z.enum(["True", "False"]),
  }),
  "items.csv": z.strictObject({
    source_file: nonempty,
    source_line: integerText,
    order_number: nonempty,
    product_code: nonempty,
    quantity: integerText,
    unit: nonempty,
    unit_price_cents: integerText,
    total_cents: integerText,
    identity_digest: digestSchema,
  }),
  "receivables.csv": z.strictObject({
    number: integerText,
    customer_code: nonempty,
    order_number: nonempty,
    installment: nonempty,
    amount_cents: integerText,
    issued_on: z.iso.date(),
    due_on: z.iso.date(),
    paid_on: z.union([z.literal(""), z.iso.date()]),
    status: z.enum(["PAGO", "EM_ABERTO", "VENCIDO"]),
    source_file: nonempty,
    source_line: integerText,
  }),
  "issues.csv": z.strictObject({
    source_file: nonempty,
    source_line: integerText,
    action: z.enum(["loaded", "corrected", "discarded", "pending"]),
    reason: z.string().regex(/^[a-z][a-z0-9_]*$/),
  }),
  "counts.csv": z.strictObject({
    source_file: nonempty,
    read: integerText,
    loaded: integerText,
    discarded: integerText,
    pending: integerText,
    corrected: integerText,
  }),
} as const;

export interface PreparedHistory {
  generationDigest: string;
  orders: {
    orderNumber: string;
    orderedOn: Date;
    customerCode: string;
    sellerCode: string;
    cancelled: boolean;
  }[];
  items: {
    sourceFile: string;
    sourceLine: number;
    orderNumber: string;
    productCode: string;
    quantity: number;
    unit: string;
    unitPriceCents: number;
    totalCents: number;
    identityDigest: string;
  }[];
  receivables: {
    number: number;
    customerCode: string;
    orderNumber: string;
    installment: string;
    amountCents: number;
    issuedOn: Date;
    dueOn: Date;
    paidOn: Date | null;
    status: "PAGO" | "EM_ABERTO" | "VENCIDO";
    sourceFile: string;
    sourceLine: number;
  }[];
  issues: {
    sourceFile: string;
    sourceLine: number;
    action: string;
    reason: string;
  }[];
  counts: {
    sourceFile: string;
    read: number;
    loaded: number;
    discarded: number;
    pending: number;
    corrected: number;
  }[];
}

const bad = () => {
  throw new Error("Invalid prepared generation");
};
function check(condition: unknown): asserts condition {
  if (!condition) bad();
}
function record(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function referenceRows(value: unknown, width: number): string[][] {
  check(Array.isArray(value) && value.length > 0);
  return value.map((row: unknown) => {
    check(
      Array.isArray(row) &&
        row.length === width &&
        row.every((item) => typeof item === "string"),
    );
    check(typeof row[0] === "string" && row[0].length > 0);
    return row;
  });
}
function string(value: unknown): string {
  check(typeof value === "string" && value.length > 0);
  return value;
}
function hex(value: unknown): string {
  const result = string(value);
  check(/^[0-9a-f]{64}$/.test(result));
  return result;
}
function integer(value: string, min = 0): number {
  check(/^(0|[1-9]\d*)$/.test(value));
  const result = Number(value);
  check(
    Number.isSafeInteger(result) && result >= min && result <= 2_147_483_647,
  );
  return result;
}
function day(value: string): Date {
  check(/^\d{4}-\d{2}-\d{2}$/.test(value));
  const result = new Date(`${value}T00:00:00.000Z`);
  check(
    !Number.isNaN(result.valueOf()) &&
      result.toISOString().slice(0, 10) === value,
  );
  return result;
}
function hash(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}
function pythonJsonString(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
function lineKey(sourceFile: string, sourceLine: number): string {
  return `${sourceFile}:${String(sourceLine)}`;
}
function inside(path: string, root: string): boolean {
  const part = relative(root, path);
  return (
    part !== ".." &&
    !part.startsWith("../") &&
    !part.startsWith("..\\") &&
    !isAbsolute(part)
  );
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${pythonJsonString(key)}:${canonical(item)}`).join(",")}}`;
  }
  return typeof value === "string"
    ? pythonJsonString(value)
    : JSON.stringify(value);
}
async function verifiedBytes(path: string, digest: string): Promise<Buffer> {
  const data = await readFile(path);
  check(hash(data) === digest);
  return data;
}
async function checkedFile(path: string, digest: string): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    await verifiedBytes(path, digest),
  );
}
function parseCsv(data: string, fields: readonly string[]): CsvRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < data.length; i += 1) {
    const char = data[i];
    check(char !== undefined);
    if (quoted) {
      if (char === '"' && data[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else {
        check(char !== "\n" && char !== "\r");
        field += char;
      }
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
      closed = false;
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      closed = false;
    } else if (char === "\r" && data[i + 1] === "\n") continue;
    else {
      check(char !== '"' && char !== "\r" && !closed);
      field += char;
    }
  }
  check(!quoted && !field && row.length === 0 && rows.length > 0);
  check(rows[0]?.join("\0") === fields.join("\0"));
  return rows.slice(1).map((values) => {
    check(values.length === fields.length);
    return Object.fromEntries(
      fields.map((name, index) => {
        const value = values[index];
        check(value !== undefined);
        return [name, value];
      }),
    ) as CsvRow;
  });
}

export async function readPreparedGeneration(
  privateRoot: string,
): Promise<PreparedHistory> {
  try {
    const root = await realpath(privateRoot);
    const pointer = pointerSchema.parse(
      JSON.parse(await readFile(join(root, "history", "current.json"), "utf8")),
    );
    const generation = hex(pointer.generation);
    check(Object.keys(pointer).length === 1);
    const directory = join(root, "history", "generations", generation);
    check(inside(await realpath(directory), root));
    const manifest = manifestSchema.parse(
      JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")),
    );
    check(manifest.generation === generation);
    const sources = manifest.sources.map((item: unknown) => {
      const source = record(item);
      return {
        path: string(source.path),
        name: string(source.name),
        sha256: hex(source.sha256),
      };
    });
    check(
      sources.length === 3 &&
        new Set(sources.map((source: { name: string }) => source.name)).size ===
          3,
    );
    for (const source of sources) {
      check(inside(await realpath(source.path), root));
      check(source.name === source.path.split(/[\\/]/).at(-1));
      await verifiedBytes(source.path, source.sha256);
    }
    const snapshot = record(manifest.snapshot);
    const snapshotPath = string(snapshot.path);
    check(inside(await realpath(snapshotPath), root));
    const reference = erpSnapshotSchema.parse(
      JSON.parse(await checkedFile(snapshotPath, hex(snapshot.sha256))),
    );
    check(Object.keys(reference).sort().join() === "customers,products");
    const customers = referenceRows(reference.customers, 4);
    const products = referenceRows(reference.products, 3);
    const customerCodes = new Set(customers.map((row) => row[0]));
    const productCodes = new Set(products.map((row) => row[0]));
    const productUnits = new Map(products.map((row) => [row[0], row[2]]));
    const sellerCodes = new Set(customers.map((row) => row[3]).filter(Boolean));
    check(
      customerCodes.size === customers.length &&
        productCodes.size === products.length,
    );
    const fileHashes = record(manifest.files);
    check(
      Object.keys(fileHashes).sort().join() ===
        Object.keys(FIELDS).sort().join(),
    );
    const files = Object.fromEntries(
      Object.keys(FIELDS).map((name) => [name, hex(fileHashes[name])]),
    ) as Record<keyof typeof FIELDS, string>;
    let sellerMapping: { path: string; sha256: string } | undefined;
    if (manifest.seller_mapping !== undefined) {
      const mapping = record(manifest.seller_mapping);
      sellerMapping = {
        path: string(mapping.path),
        sha256: hex(mapping.sha256),
      };
      check(inside(await realpath(sellerMapping.path), root));
      const approvals = z
        .record(nonempty, nonempty)
        .parse(
          JSON.parse(
            await checkedFile(sellerMapping.path, sellerMapping.sha256),
          ),
        );
      check(
        Object.values(approvals).every(
          (code) => typeof code === "string" && sellerCodes.has(code),
        ),
      );
    }
    const summary = {
      version: 1,
      sources,
      snapshot: { path: snapshotPath, sha256: snapshot.sha256 },
      files,
      ...(sellerMapping ? { seller_mapping: sellerMapping } : {}),
    };
    check(hash(canonical(summary)) === generation);
    const csv = {} as Record<keyof typeof FIELDS, CsvRow[]>;
    for (const [name, fields] of Object.entries(FIELDS)) {
      const path = join(directory, name);
      check(inside(await realpath(path), root));
      csv[name as keyof typeof FIELDS] = parseCsv(
        await checkedFile(path, files[name as keyof typeof FIELDS]),
        fields,
      );
      for (const row of csv[name as keyof typeof FIELDS]) {
        csvRowSchemas[name as keyof typeof FIELDS].parse(row);
      }
    }
    const names = new Set(
      sources.map((source: { name: string }) => source.name),
    );
    const orders = csv["orders.csv"].map((row) => {
      check(row.cancelled === "True" || row.cancelled === "False");
      check(
        customerCodes.has(row.customer_code) &&
          sellerCodes.has(row.seller_code),
      );
      return {
        orderNumber: string(row.order_number),
        orderedOn: day(row.ordered_on),
        customerCode: string(row.customer_code),
        sellerCode: string(row.seller_code),
        cancelled: row.cancelled === "True",
      };
    });
    const orderNumbers = new Set(orders.map((item) => item.orderNumber));
    check(orderNumbers.size === orders.length);
    const items = csv["items.csv"].map((row) => {
      const quantity = integer(row.quantity, 1);
      const unitPriceCents = integer(row.unit_price_cents);
      const totalCents = integer(row.total_cents);
      check(
        names.has(row.source_file) &&
          orderNumbers.has(row.order_number) &&
          productCodes.has(row.product_code) &&
          productUnits.get(row.product_code)?.toUpperCase() ===
            row.unit.toUpperCase() &&
          totalCents === quantity * unitPriceCents,
      );
      return {
        sourceFile: row.source_file,
        sourceLine: integer(row.source_line, 1),
        orderNumber: row.order_number,
        productCode: string(row.product_code),
        quantity,
        unit: string(row.unit),
        unitPriceCents,
        totalCents,
        identityDigest: hex(row.identity_digest),
      };
    });
    check(
      new Set(items.map((item) => lineKey(item.sourceFile, item.sourceLine)))
        .size === items.length,
    );
    check(
      new Set(items.map((item) => item.identityDigest)).size === items.length,
    );
    check(
      orders.every((order) =>
        items.some((item) => item.orderNumber === order.orderNumber),
      ),
    );
    const receivables = csv["receivables.csv"].map((row) => {
      const issuedOn = day(row.issued_on);
      const dueOn = day(row.due_on);
      const paidOn = row.paid_on ? day(row.paid_on) : null;
      check(
        issuedOn < new Date("2026-10-01T00:00:00Z") &&
          dueOn >= issuedOn &&
          (paidOn === null || paidOn >= issuedOn),
      );
      check(
        ["PAGO", "EM_ABERTO", "VENCIDO"].includes(row.status) &&
          names.has(row.source_file) &&
          customerCodes.has(row.customer_code) &&
          (row.status === "PAGO" ? paidOn !== null : paidOn === null),
      );
      return {
        number: integer(row.number, 1),
        customerCode: string(row.customer_code),
        orderNumber: string(row.order_number),
        installment: string(row.installment),
        amountCents: integer(row.amount_cents),
        issuedOn,
        dueOn,
        paidOn,
        status: row.status as "PAGO" | "EM_ABERTO" | "VENCIDO",
        sourceFile: row.source_file,
        sourceLine: integer(row.source_line, 1),
      };
    });
    check(
      new Set(receivables.map((item) => item.number)).size ===
        receivables.length,
    );
    const issues = csv["issues.csv"].map((row) => {
      check(
        names.has(row.source_file) &&
          ["loaded", "discarded", "pending", "corrected"].includes(row.action),
      );
      check(/^[a-z][a-z0-9_]*$/.test(row.reason));
      return {
        sourceFile: row.source_file,
        sourceLine: integer(row.source_line, 1),
        action: row.action,
        reason: row.reason,
      };
    });
    check(
      new Set(
        issues.map(
          (row) =>
            `${lineKey(row.sourceFile, row.sourceLine)}:${row.action}:${row.reason}`,
        ),
      ).size === issues.length,
    );
    const finalIssues = issues.filter((row) => row.action !== "corrected");
    const finalLines = new Set(
      finalIssues.map((row) => lineKey(row.sourceFile, row.sourceLine)),
    );
    check(finalLines.size === finalIssues.length);
    const loadedLines = new Set(
      issues
        .filter((row) => row.action === "loaded")
        .map((row) => lineKey(row.sourceFile, row.sourceLine)),
    );
    check(
      issues
        .filter((row) => row.action === "corrected")
        .every((row) =>
          loadedLines.has(lineKey(row.sourceFile, row.sourceLine)),
        ),
    );
    check(
      items.every(
        (item) =>
          item.sourceFile === sources[1]?.name &&
          loadedLines.has(lineKey(item.sourceFile, item.sourceLine)),
      ),
    );
    check(
      receivables.every(
        (item) =>
          item.sourceFile === sources[2]?.name &&
          loadedLines.has(lineKey(item.sourceFile, item.sourceLine)),
      ),
    );
    const counts = csv["counts.csv"].map((row) => {
      check(names.has(row.source_file));
      const read = integer(row.read),
        loaded = integer(row.loaded),
        discarded = integer(row.discarded);
      const pending = integer(row.pending),
        corrected = integer(row.corrected);
      check(read === loaded + discarded + pending && corrected <= loaded);
      for (const [action, target] of [
        ["loaded", loaded],
        ["discarded", discarded],
        ["pending", pending],
      ] as const) {
        check(
          issues.filter(
            (item) =>
              item.sourceFile === row.source_file && item.action === action,
          ).length === target,
        );
      }
      check(
        new Set(
          issues
            .filter(
              (item) =>
                item.sourceFile === row.source_file &&
                item.action === "corrected",
            )
            .map((item) => item.sourceLine),
        ).size === corrected,
      );
      return {
        sourceFile: row.source_file,
        read,
        loaded,
        discarded,
        pending,
        corrected,
      };
    });
    check(
      counts.length === 3 &&
        new Set(counts.map((row) => row.sourceFile)).size === 3,
    );
    const countsBySource = new Map(counts.map((row) => [row.sourceFile, row]));
    check(
      countsBySource.get(sources[1]?.name ?? "")?.loaded === items.length &&
        countsBySource.get(sources[2]?.name ?? "")?.loaded ===
          receivables.length,
    );
    check(orders.length + items.length + receivables.length > 0);
    return {
      generationDigest: generation,
      orders,
      items,
      receivables,
      issues,
      counts,
    };
  } catch {
    throw new Error("Invalid prepared generation");
  }
}
