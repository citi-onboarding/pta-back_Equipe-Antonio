import { describe, expect, it, vi } from "vitest";

import {
  importChurnScores,
  parseChurnScoresFile,
  type ChurnScoreRow,
} from "./churn-risk.import.js";

const header = "customer_code,band,reason,reason_text,computed_on";

function line(overrides: Partial<Record<string, string>> = {}): string {
  const row = {
    customer_code: "C9001",
    band: "high",
    reason: "spend_drop",
    reason_text: "comprou 62% menos nos últimos 3 meses",
    computed_on: "2026-12-01",
    ...overrides,
  };
  return [
    row.customer_code,
    row.band,
    row.reason,
    row.reason_text,
    row.computed_on,
  ].join(",");
}

function file(...lines: string[]): Uint8Array {
  return Buffer.from(`${[header, ...lines].join("\n")}\n`, "utf8");
}

function rowsOf(content: Uint8Array): ChurnScoreRow[] {
  const parsed = parseChurnScoresFile(content);
  if (!parsed.ok) throw new Error(`Refused: ${parsed.issues.join(", ")}`);
  return parsed.rows;
}

function issuesOf(content: Uint8Array): string[] {
  const parsed = parseChurnScoresFile(content);
  if (parsed.ok) throw new Error("The file was accepted.");
  return parsed.issues;
}

function manyRows(count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    line({ customer_code: `C${String(index)}` }),
  );
}

const quoted = '"atraso de 12 dias, acima do ""normal"", e 2 títulos vencidos"';

describe("churn score file", () => {
  it("reads the columns the model writes, with a capital first letter (T13)", () => {
    expect(rowsOf(file(line()))).toEqual([
      {
        customerCode: "C9001",
        band: "high",
        mainReason: "Comprou 62% menos nos últimos 3 meses",
        scoredOn: "2026-12-01",
      },
    ]);
  });

  it.each([
    { name: "as written", transform: (text: string) => text },
    { name: "with a BOM", transform: (text: string) => `\uFEFF${text}` },
    {
      name: "with CRLF",
      transform: (text: string) => text.replaceAll("\n", "\r\n"),
    },
    {
      name: "without a final newline",
      transform: (text: string) => text.slice(0, -1),
    },
  ])("keeps quoted commas and quotes $name (T13)", ({ transform }) => {
    const text = `${header}\n${line({ reason_text: quoted })}\n`;

    expect(rowsOf(Buffer.from(transform(text), "utf8"))[0]?.mainReason).toBe(
      'Atraso de 12 dias, acima do "normal", e 2 títulos vencidos',
    );
  });

  it("capitalizes an accented first letter (T13)", () => {
    const rows = rowsOf(file(line({ reason_text: "último pedido antigo" })));

    expect(rows[0]?.mainReason).toBe("Último pedido antigo");
  });

  it.each([
    "days_without_order",
    "no_recent_order",
    "gap_above_usual",
    "interval_growing",
    "spend_drop",
    "order_count_drop",
    "overdue_titles",
    "overdue_growing",
  ])("accepts the reason code %s", (reason) => {
    expect(rowsOf(file(line({ reason })))).toHaveLength(1);
  });

  it("accepts the limits: 64-character code, 300-character text, 10,000 rows (T11)", () => {
    expect(
      rowsOf(
        file(
          line({
            customer_code: "C".repeat(64),
            reason_text: "a".repeat(300),
          }),
        ),
      ),
    ).toHaveLength(1);
    expect(rowsOf(file(...manyRows(10_000)))).toHaveLength(10_000);
  });

  it.each([
    {
      name: "an unknown band on the last row",
      content: file(
        line(),
        line({ customer_code: "C9002", band: "altíssimo" }),
      ),
      issue: "line 3 band",
    },
    {
      name: "an unknown reason code",
      content: file(line({ reason: "SECRET_reason" })),
      issue: "line 2 reason",
    },
    {
      name: "an empty reason code",
      content: file(line({ reason: "" })),
      issue: "line 2 reason",
    },
    {
      name: "an empty reason text",
      content: file(line({ reason_text: "   " })),
      issue: "line 2 reason_text",
    },
    {
      name: "a 301-character reason text",
      content: file(line({ reason_text: "a".repeat(301) })),
      issue: "line 2 reason_text",
    },
    {
      name: "a control character in the reason text",
      content: file(line({ reason_text: "SECRET\u0007texto" })),
      issue: "line 2 reason_text",
    },
    {
      name: "a replacement character in the reason text",
      content: file(line({ reason_text: "SECRET\uFFFDtexto" })),
      issue: "line 2 reason_text",
    },
    {
      name: "an empty customer code",
      content: file(line({ customer_code: "" })),
      issue: "line 2 customer_code",
    },
    {
      name: "a 65-character customer code",
      content: file(line({ customer_code: "S".repeat(65) })),
      issue: "line 2 customer_code",
    },
    {
      name: "a bad date",
      content: file(line({ computed_on: "2026-02-30" })),
      issue: "line 2 computed_on",
    },
    {
      name: "two calculation dates",
      content: file(
        line(),
        line({ customer_code: "C9002", computed_on: "2026-12-02" }),
      ),
      issue: "line 3 computed_on",
    },
    {
      name: "a repeated customer code",
      content: file(line(), line({ band: "low" })),
      issue: "line 3 customer_code",
    },
    {
      name: "the camelCase header of the task text",
      content: Buffer.from(
        `customerCode,band,mainReason,scoredOn\nC9001,high,SECRET,2026-12-01\n`,
      ),
      issue: "(header)",
    },
    {
      name: "a missing column",
      content: file("C9001,high,spend_drop,SECRET"),
      issue: "line 2 columns",
    },
    {
      name: "an extra column",
      content: file(`${line()},SECRET`),
      issue: "line 2 columns",
    },
    {
      name: "an empty line between rows",
      content: file(line(), "", line({ customer_code: "C9002" })),
      issue: "line 3 columns",
    },
    {
      name: "an unclosed quote",
      content: file(line({ reason_text: '"SECRET' })),
      issue: "line 2 quotes",
    },
    {
      name: "a quote in the middle of a field",
      content: file(line({ reason_text: 'SECRET "x"' })),
      issue: "line 2 quotes",
    },
    {
      name: "text after a closing quote",
      content: file(line({ reason_text: '"a" SECRET' })),
      issue: "line 2 quotes",
    },
    {
      name: "a header only",
      content: file(),
      issue: "(rows)",
    },
    {
      name: "an empty file",
      content: Buffer.from(""),
      issue: "(header)",
    },
    {
      name: "10,001 rows",
      content: file(...manyRows(10_001)),
      issue: "(rows)",
    },
    {
      name: "invalid UTF-8",
      content: Buffer.concat([file(line()), Buffer.from([0xc3, 0x28])]),
      issue: "(encoding)",
    },
  ])(
    "refuses $name and names no value from the file (T11)",
    ({ content, issue }) => {
      const issues = issuesOf(content);

      expect(issues).toContain(issue);
      expect(issues.join(" ")).not.toMatch(/SECRET|altíssimo|C9001|2026/);
    },
  );
});

describe("importing churn scores", () => {
  const rows: ChurnScoreRow[] = [
    {
      customerCode: "C9001",
      band: "high",
      mainReason: "Motivo",
      scoredOn: "2026-12-01",
    },
    {
      customerCode: "C9002",
      band: "low",
      mainReason: "Motivo",
      scoredOn: "2026-12-01",
    },
  ];
  const loadedAt = new Date("2026-12-07T12:00:00Z");

  it("replaces the scores when every customer exists", async () => {
    const repository = {
      findExistingCustomerCodes: vi.fn().mockResolvedValue(["C9001", "C9002"]),
      replaceScores: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      importChurnScores(repository, rows, loadedAt),
    ).resolves.toEqual({ ok: true, written: 2 });
    expect(repository.replaceScores).toHaveBeenCalledWith(rows, loadedAt);
  });

  it("writes nothing when a customer does not exist (T11)", async () => {
    const repository = {
      findExistingCustomerCodes: vi.fn().mockResolvedValue(["C9001"]),
      replaceScores: vi.fn(),
    };

    await expect(
      importChurnScores(repository, rows, loadedAt),
    ).resolves.toEqual({ ok: false, unknownCustomers: 1 });
    expect(repository.replaceScores).not.toHaveBeenCalled();
  });
});
