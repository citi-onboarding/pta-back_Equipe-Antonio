import { describe, expect, it } from "vitest";

import {
  customerCodeParamSchema,
  customerRecordResponseSchema,
  customerSearchResponseSchema,
  searchQuerySchema,
} from "./customers.schemas.js";

const summary = {
  code: "C0001",
  companyName: "Construtora Maracatu",
  cnpj: "12.345.678/0001-90",
  city: "Recife",
  state: "PE",
  seller: "Juliana Freitas",
  status: "ATIVO",
};

const record = {
  ...summary,
  segment: "Construtoras",
  access: "FULL",
  titles: [],
  creditLimitCents: 5_000_000,
  openCents: 1_800_000,
  overdueCents: 600_000,
  availableCents: 2_600_000,
  overdueReceivables: [
    { number: 3, amountCents: 600_000, dueOn: "2026-11-17", daysOverdue: 12 },
  ],
  newOrder: { allowed: false, reasons: ["OVERDUE_RECEIVABLES"] },
  asOf: "2026-11-29",
  dataAsOf: "2026-11-29T13:00:00.000Z",
};

const searchSummary = { ...summary, hasOverdue: true };

describe("searchQuerySchema", () => {
  it.each([
    { input: "ab", expected: "ab" },
    { input: " ab ", expected: "ab" },
    { input: "x".repeat(100), expected: "x".repeat(100) },
    { input: "  maracatu  ", expected: "maracatu" },
  ])("accepts the text $input after trimming", ({ input, expected }) => {
    expect(searchQuerySchema.parse({ search: input })).toEqual({
      search: expected,
    });
  });

  it.each([
    { name: "missing", query: {} },
    { name: "empty", query: { search: "" } },
    { name: "blank", query: { search: "   " } },
    { name: "one character", query: { search: "a" } },
    { name: "one character with spaces", query: { search: " a " } },
    { name: "one wildcard character", query: { search: "%" } },
    { name: "101 characters", query: { search: "x".repeat(101) } },
    { name: "sent twice", query: { search: ["ab", "cd"] } },
  ])("rejects a search that is $name", ({ query }) => {
    expect(searchQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe("customerCodeParamSchema", () => {
  it.each(["C", "C0001", "c0001", "x".repeat(64)])(
    "accepts the code %s as it is",
    (code) => {
      expect(customerCodeParamSchema.parse({ code })).toEqual({ code });
    },
  );

  it.each(["", "x".repeat(65)])("rejects a code of %s", (code) => {
    expect(customerCodeParamSchema.safeParse({ code }).success).toBe(false);
  });
});

describe("customerSearchResponseSchema", () => {
  it("keeps only the documented summary fields", () => {
    const parsed = customerSearchResponseSchema.parse({
      customers: [
        {
          ...searchSummary,
          sellerEmail: "juliana@example.com",
          registeredOn: "2020",
        },
      ],
      internal: true,
    });

    expect(parsed).toEqual({ customers: [searchSummary] });
  });

  it.each([
    { name: "an unknown status", change: { status: "ACTIVE" } },
    { name: "a missing city", change: { city: undefined } },
    { name: "a missing overdue flag", change: { hasOverdue: undefined } },
    { name: "a non-boolean overdue flag", change: { hasOverdue: "false" } },
  ])("rejects a customer with $name", ({ change }) => {
    expect(
      customerSearchResponseSchema.safeParse({
        customers: [{ ...searchSummary, ...change }],
      }).success,
    ).toBe(false);
  });
});

describe("customerRecordResponseSchema", () => {
  it("keeps only the documented record fields", () => {
    const parsed = customerRecordResponseSchema.parse({
      ...record,
      sellerEmail: "juliana@example.com",
      overdueReceivables: [
        { ...record.overdueReceivables[0], erpStatus: "VENCIDO" },
      ],
    });

    expect(parsed).toEqual(record);
  });

  it("serializes only the documented title fields and exposes nullable credit for former sellers", () => {
    const title = {
      number: 7,
      amountCents: 75_000,
      issuedOn: "2026-10-12",
      dueOn: "2026-10-20",
      paidOn: null,
    };
    const historical = {
      ...record,
      access: "FORMER_SELLER",
      titles: [title],
      creditLimitCents: null,
      openCents: null,
      overdueCents: null,
      availableCents: null,
      overdueReceivables: null,
      newOrder: null,
    };
    expect(
      customerRecordResponseSchema.parse({
        ...historical,
        titles: [{ ...title, status: "VENCIDO" }],
      }),
    ).toEqual(historical);
    expect(
      customerRecordResponseSchema.safeParse({
        ...historical,
        creditLimitCents: 0,
      }).success,
    ).toBe(false);
    expect(
      customerRecordResponseSchema.safeParse({
        ...historical,
        access: "FULL",
      }).success,
    ).toBe(false);
  });

  it("accepts a negative available credit", () => {
    expect(
      customerRecordResponseSchema.safeParse({ ...record, availableCents: -50 })
        .success,
    ).toBe(true);
  });

  it.each([
    { name: "a fractional amount", change: { creditLimitCents: 1.5 } },
    { name: "an unknown status", change: { status: "ACTIVE" } },
    { name: "an asOf that is not an ISO day", change: { asOf: "29/11/2026" } },
    { name: "a record without dataAsOf", change: { dataAsOf: undefined } },
    { name: "a dataAsOf that is a day", change: { dataAsOf: "2026-11-29" } },
    {
      name: "an unknown new-order reason",
      change: { newOrder: { allowed: false, reasons: ["TOO_RICH"] } },
    },
    {
      name: "a due date that is not an ISO day",
      change: {
        overdueReceivables: [
          { number: 3, amountCents: 1, dueOn: "17/11/2026", daysOverdue: 12 },
        ],
      },
    },
    {
      name: "an overdue receivable with no days overdue",
      change: {
        overdueReceivables: [
          { number: 3, amountCents: 1, dueOn: "2026-11-29", daysOverdue: 0 },
        ],
      },
    },
    {
      name: "a receivable number that is not an integer",
      change: {
        overdueReceivables: [
          { number: "3", amountCents: 1, dueOn: "2026-11-17", daysOverdue: 12 },
        ],
      },
    },
  ])("rejects a record with $name", ({ change }) => {
    expect(
      customerRecordResponseSchema.safeParse({ ...record, ...change }).success,
    ).toBe(false);
  });
});
