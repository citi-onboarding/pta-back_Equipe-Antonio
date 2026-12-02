import { describe, expect, it } from "vitest";

import { calculateCredit, decideNewOrder } from "./credit.js";
import type { UnpaidReceivable } from "./credit.js";

const asOf = "2026-11-29";

function receivable(
  number: number,
  amountCents: number,
  dueOn: string,
): UnpaidReceivable {
  return { number, amountCents, dueOn };
}

describe("calculateCredit", () => {
  it("splits unpaid receivables into open and overdue and keeps the limit left", () => {
    const credit = calculateCredit(
      5_000_000,
      [
        receivable(1, 1_200_000, "2026-12-20"),
        receivable(2, 600_000, "2026-12-05"),
        receivable(3, 600_000, "2026-11-17"),
      ],
      asOf,
    );

    expect(credit).toEqual({
      openCents: 1_800_000,
      overdueCents: 600_000,
      availableCents: 2_600_000,
      overdueReceivables: [
        {
          number: 3,
          amountCents: 600_000,
          dueOn: "2026-11-17",
          daysOverdue: 12,
        },
      ],
    });
  });

  it("treats a receivable due today as open and one due yesterday as overdue by one day", () => {
    const credit = calculateCredit(
      1_000_000,
      [receivable(10, 100, "2026-11-29"), receivable(11, 200, "2026-11-28")],
      asOf,
    );

    expect(credit.openCents).toBe(100);
    expect(credit.overdueCents).toBe(200);
    expect(credit.overdueReceivables).toEqual([
      { number: 11, amountCents: 200, dueOn: "2026-11-28", daysOverdue: 1 },
    ]);
  });

  it("orders overdue receivables by due date and then by number, and sums them", () => {
    const credit = calculateCredit(
      10_000,
      [
        receivable(30, 5, "2026-11-20"),
        receivable(20, 7, "2026-11-10"),
        receivable(10, 11, "2026-11-20"),
      ],
      asOf,
    );

    expect(credit.overdueReceivables.map((item) => item.number)).toEqual([
      20, 10, 30,
    ]);
    expect(credit.overdueCents).toBe(23);
  });

  it("lets the available credit go negative", () => {
    const credit = calculateCredit(
      100,
      [receivable(1, 150, "2026-12-30")],
      asOf,
    );

    expect(credit.availableCents).toBe(-50);
  });

  it("gives zero available credit for a zero limit without receivables", () => {
    expect(calculateCredit(0, [], asOf)).toEqual({
      openCents: 0,
      overdueCents: 0,
      availableCents: 0,
      overdueReceivables: [],
    });
  });
});

describe("decideNewOrder", () => {
  it.each([
    { status: "ATIVO", overdue: false, reasons: [] },
    { status: "ATIVO", overdue: true, reasons: ["OVERDUE_RECEIVABLES"] },
    { status: "BLOQUEADO", overdue: false, reasons: ["CUSTOMER_BLOCKED"] },
    {
      status: "BLOQUEADO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED"],
    },
    { status: "INATIVO", overdue: false, reasons: ["CUSTOMER_INACTIVE"] },
    {
      status: "INATIVO",
      overdue: true,
      reasons: ["OVERDUE_RECEIVABLES", "CUSTOMER_INACTIVE"],
    },
  ] as const)(
    "gives $reasons for $status with overdue receivables: $overdue",
    ({ status, overdue, reasons }) => {
      expect(decideNewOrder(status, overdue)).toEqual({
        allowed: reasons.length === 0,
        reasons,
      });
    },
  );
});
