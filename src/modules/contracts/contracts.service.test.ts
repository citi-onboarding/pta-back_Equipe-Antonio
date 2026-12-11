import { describe, expect, it } from "vitest";

import { addDays } from "../../shared/time/business-date.js";
import {
  createContractsService,
  describeContract,
  type ContractRow,
} from "./contracts.service.js";

const TODAY = "2026-11-30";
const WINDOW = 30;

interface Terms {
  minimumMonthlyCents?: number;
  endsOn: string;
  noticeDays: number;
  autoRenewal?: boolean;
  hasAmendment?: boolean;
}

function describeOn(terms: Terms, today = TODAY, warningDays = WINDOW) {
  return describeContract(
    {
      minimumMonthlyCents: 0,
      autoRenewal: false,
      hasAmendment: false,
      ...terms,
    },
    today,
    warningDays,
  );
}

describe("describeContract", () => {
  it.each([
    [5_000_000, 30, 31, "on_track"],
    [5_000_000, 30, 30, "notify_by"],
    [5_000_001, 30, 61, "on_track"],
    [5_000_001, 30, 60, "notify_by"],
    [5_000_000, 10, 11, "on_track"],
    [5_000_000, 10, 10, "notify_by"],
    [5_000_001, 10, 60, "notify_by"],
  ] as const)(
    "classifies volume %i with a configured window of %i at %i days as %s",
    (minimumMonthlyCents, warningDays, daysUntilDeadline, expected) => {
      const deadline = addDays(TODAY, daysUntilDeadline);
      const terms = {
        endsOn: addDays(deadline, 15),
        noticeDays: 15,
        minimumMonthlyCents,
      };

      expect(describeOn(terms, TODAY, warningDays)).toEqual({
        noticeDeadline: deadline,
        situation: expected,
      });
    },
  );

  it("uses the stored end date of the latest amendment (T01)", () => {
    expect(
      describeOn({ endsOn: "2027-02-15", noticeDays: 60, hasAmendment: true }),
    ).toEqual({
      noticeDeadline: "2026-12-17",
      situation: "notify_by",
    });
  });

  it("is on track far from the deadline (T02)", () => {
    expect(describeOn({ endsOn: "2027-07-15", noticeDays: 90 })).toEqual({
      noticeDeadline: "2027-04-16",
      situation: "on_track",
    });
  });

  it("flags an overdue notice and an expired contract (T03)", () => {
    expect(describeOn({ endsOn: "2026-12-20", noticeDays: 30 })).toEqual({
      noticeDeadline: "2026-11-20",
      situation: "notice_overdue",
    });
    expect(describeOn({ endsOn: "2026-10-31", noticeDays: 30 }).situation).toBe(
      "expired",
    );
  });

  it("keeps the deadline but distinguishes automatic renewal after the end (T04)", () => {
    const base = { endsOn: "2027-01-31", noticeDays: 45 };
    expect(describeOn({ ...base, autoRenewal: true })).toEqual(
      describeOn({ ...base, autoRenewal: false }),
    );
    expect(describeOn({ ...base, hasAmendment: true })).toEqual(
      describeOn({ ...base, hasAmendment: false }),
    );
    const renewed = describeOn({
      endsOn: "2026-10-31",
      noticeDays: 30,
      autoRenewal: true,
    });
    expect(renewed.noticeDeadline).toBe("2026-10-01");
    expect(renewed.situation).toBe("renewed_automatically");
    expect(describeOn({ endsOn: "2026-10-31", noticeDays: 30 }).situation).toBe(
      "expired",
    );
  });

  it.each([
    { deadline: "2026-12-31", expected: "on_track" },
    { deadline: "2026-12-30", expected: "notify_by" },
    { deadline: "2026-12-01", expected: "notify_by" },
    { deadline: "2026-11-30", expected: "notify_by" },
    { deadline: "2026-11-29", expected: "notice_overdue" },
  ])(
    "classifies a deadline of $deadline as $expected (T05)",
    ({ deadline, expected }) => {
      // Notice of 10 days, so the end date is 10 days after the deadline (always later than today).
      const endsOn = addDays(deadline, 10);
      const result = describeOn({ endsOn, noticeDays: 10 });
      expect(result.noticeDeadline).toBe(deadline);
      expect(result.situation).toBe(expected);
    },
  );

  it("keeps the contract in force on its end date and expires it the next day (T06)", () => {
    expect(describeOn({ endsOn: "2026-11-30", noticeDays: 30 }).situation).toBe(
      "notice_overdue",
    );
    expect(describeOn({ endsOn: "2026-11-29", noticeDays: 30 }).situation).toBe(
      "expired",
    );
    expect(describeOn({ endsOn: "2026-11-30", noticeDays: 0 }).situation).toBe(
      "notify_by",
    );
  });

  it.each([
    { endsOn: "2027-03-01", noticeDays: 1, expected: "2027-02-28" },
    { endsOn: "2028-03-01", noticeDays: 1, expected: "2028-02-29" },
    { endsOn: "2027-01-15", noticeDays: 30, expected: "2026-12-16" },
  ])(
    "computes the deadline $expected at month and year edges (T07)",
    ({ endsOn, noticeDays, expected }) => {
      expect(describeOn({ endsOn, noticeDays }).noticeDeadline).toBe(expected);
    },
  );

  it("honors a custom warning window (T09)", () => {
    // Deadline 11 days after today, then exactly 10 days after today.
    expect(
      describeOn({ endsOn: "2027-01-10", noticeDays: 30 }, TODAY, 10).situation,
    ).toBe("on_track");
    expect(
      describeOn({ endsOn: "2027-01-09", noticeDays: 30 }, TODAY, 10).situation,
    ).toBe("notify_by");
  });
});

function row(number: string, endsOn: string, noticeDays: number): ContractRow {
  return {
    number,
    customer: { code: "C0001", companyName: "Fictional Company" },
    startsOn: "2026-01-01",
    endsOn,
    noticeDays,
    minimumMonthlyCents: 0,
    autoRenewal: false,
    hasAmendment: false,
  };
}

function serviceWith(rows: ContractRow[], clock: string, warningDays = WINDOW) {
  return createContractsService(
    { listContracts: () => Promise.resolve(rows) },
    () => new Date(clock),
    warningDays,
  );
}

describe("createContractsService", () => {
  it("uses the Recife day of the injected clock on every call (T08)", async () => {
    // Deadline 2026-11-30: endsOn 2026-12-30 minus 30 notice days.
    const rows = [row("T-001", "2026-12-30", 30)];

    const beforeMidnight = await serviceWith(
      rows,
      "2026-12-01T01:30:00Z",
    ).list();
    expect(beforeMidnight.asOf).toBe("2026-11-30");
    expect(beforeMidnight.contracts[0]?.situation).toBe("notify_by");

    const afterMidnight = await serviceWith(
      rows,
      "2026-12-01T03:00:00Z",
    ).list();
    expect(afterMidnight.asOf).toBe("2026-12-01");
    expect(afterMidnight.contracts[0]?.situation).toBe("notice_overdue");
  });

  it("orders by ascending deadline, then number, and returns only documented keys (T10)", async () => {
    const withExtras = {
      ...row("T-004", "2027-06-30", 30),
      cnpj: "00000000000100",
      paymentTermsDays: 28,
      minimumMonthlyCents: 100000,
    };
    const rows = [
      row("T-003", "2027-03-31", 30), // deadline 2027-03-01
      withExtras, // deadline 2027-05-31
      row("T-002", "2026-12-20", 30), // deadline 2026-11-20 (past)
      row("T-001", "2027-03-31", 30), // same deadline as T-003
    ];

    const { contracts } = await serviceWith(
      rows,
      "2026-11-30T12:00:00Z",
    ).list();

    expect(contracts.map((contract) => contract.number)).toEqual([
      "T-002",
      "T-001",
      "T-003",
      "T-004",
    ]);
    for (const contract of contracts) {
      expect(Object.keys(contract).sort()).toEqual([
        "customer",
        "endsOn",
        "hasAmendment",
        "noticeDeadline",
        "number",
        "situation",
      ]);
      expect(Object.keys(contract.customer).sort()).toEqual([
        "code",
        "companyName",
      ]);
    }
  });
});
