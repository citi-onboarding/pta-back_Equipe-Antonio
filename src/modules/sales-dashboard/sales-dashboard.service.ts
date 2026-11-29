import type { Role } from "../../shared/database/generated/enums.js";
import {
  type BusinessWeek,
  type CivilDate,
  daysBetween,
  lastClosedWeek,
  previousWeek,
  todayInRecife,
  weekStartingOn,
} from "../../shared/time/business-date.js";

/** First day of receivables published by the ERP. */
const ERP_RECEIVABLES_START: CivilDate = "2026-10-01";
/** First Monday whose week and previous week both start on or after the ERP start. */
const EARLIEST_WEEK_START: CivilDate = "2026-10-12";

export interface RevenueRow {
  seller: string;
  state: string;
  totalCents: number;
  previousTotalCents: number;
}

export interface OverdueRow {
  customerCode: string;
  companyName: string;
  seller: string;
  state: string;
  number: number;
  amountCents: number;
  dueOn: CivilDate;
}

export interface SalesDashboardRepository {
  readWeeklyRevenue(weeks: {
    week: BusinessWeek;
    previousWeek: BusinessWeek;
  }): Promise<RevenueRow[]>;
  /** Unpaid receivables due before `asOf`; with `sellerUserId`, only that seller's portfolio. */
  readOverdueReceivables(query: {
    asOf: CivilDate;
    sellerUserId?: string;
  }): Promise<OverdueRow[]>;
}

export interface OverdueCustomers {
  asOf: CivilDate;
  customers: {
    customerCode: string;
    companyName: string;
    seller: string;
    state: string;
    overdueCents: number;
    maxDaysOverdue: number;
    receivables: {
      number: number;
      amountCents: number;
      dueOn: CivilDate;
      daysOverdue: number;
    }[];
  }[];
}

export interface WeeklyRevenue {
  week: BusinessWeek;
  previousWeek: BusinessWeek;
  totalCents: number;
  previousTotalCents: number;
  bySeller: {
    seller: string;
    totalCents: number;
    previousTotalCents: number;
  }[];
  byState: { state: string; totalCents: number; previousTotalCents: number }[];
}

interface WeekSums {
  totalCents: number;
  previousTotalCents: number;
}

/** Code-point order, so the result does not depend on the server locale. */
function compareNames(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function breakdown(
  rows: RevenueRow[],
  keyOf: (row: RevenueRow) => string,
): [string, WeekSums][] {
  const sums = new Map<string, WeekSums>();
  for (const row of rows) {
    const key = keyOf(row);
    const current = sums.get(key) ?? { totalCents: 0, previousTotalCents: 0 };
    sums.set(key, {
      totalCents: current.totalCents + row.totalCents,
      previousTotalCents: current.previousTotalCents + row.previousTotalCents,
    });
  }
  return [...sums.entries()].sort(
    ([nameA, a], [nameB, b]) =>
      b.totalCents - a.totalCents || compareNames(nameA, nameB),
  );
}

type OverdueCustomer = OverdueCustomers["customers"][number];

/** Groups overdue rows by customer and orders customers and receivables. */
function groupOverdueRows(
  rows: OverdueRow[],
  asOf: CivilDate,
): OverdueCustomer[] {
  const byCustomer = new Map<string, OverdueCustomer>();
  for (const row of rows) {
    const daysOverdue = daysBetween(row.dueOn, asOf);
    const customer = byCustomer.get(row.customerCode) ?? {
      customerCode: row.customerCode,
      companyName: row.companyName,
      seller: row.seller,
      state: row.state,
      overdueCents: 0,
      maxDaysOverdue: 0,
      receivables: [],
    };
    customer.overdueCents += row.amountCents;
    customer.maxDaysOverdue = Math.max(customer.maxDaysOverdue, daysOverdue);
    customer.receivables.push({
      number: row.number,
      amountCents: row.amountCents,
      dueOn: row.dueOn,
      daysOverdue,
    });
    byCustomer.set(row.customerCode, customer);
  }
  const customers = [...byCustomer.values()];
  for (const customer of customers)
    customer.receivables.sort(
      (a, b) => b.daysOverdue - a.daysOverdue || a.number - b.number,
    );
  customers.sort(
    (a, b) =>
      b.maxDaysOverdue - a.maxDaysOverdue ||
      b.overdueCents - a.overdueCents ||
      compareNames(a.customerCode, b.customerCode),
  );
  return customers;
}

export class WeekNotAvailableError extends Error {
  constructor(
    readonly reason: "open" | "not_covered",
    message: string,
  ) {
    super(message);
  }
}

export function createSalesDashboardService({
  repository,
  now,
}: {
  repository: SalesDashboardRepository;
  now: () => number;
}) {
  function selectWeek(weekStart: CivilDate | undefined): BusinessWeek {
    const today = todayInRecife(new Date(now()));
    const week =
      weekStart === undefined
        ? lastClosedWeek(today)
        : weekStartingOn(weekStart);
    if (week.end >= today)
      throw new WeekNotAvailableError(
        "open",
        "The chosen week has not closed yet in Recife time.",
      );
    if (previousWeek(week).start < ERP_RECEIVABLES_START)
      throw new WeekNotAvailableError(
        "not_covered",
        `Revenue is available only for weeks starting on or after ${EARLIEST_WEEK_START}.`,
      );
    return week;
  }

  async function overdueCustomers(user: {
    id: string;
    role: Role;
  }): Promise<OverdueCustomers> {
    const asOf = todayInRecife(new Date(now()));
    // RN-08: a seller only sees the portfolio stored on their own user record.
    const rows = await repository.readOverdueReceivables(
      user.role === "SELLER" ? { asOf, sellerUserId: user.id } : { asOf },
    );
    return { asOf, customers: groupOverdueRows(rows, asOf) };
  }

  return {
    async weeklyRevenue(weekStart?: CivilDate): Promise<WeeklyRevenue> {
      const week = selectWeek(weekStart);
      const weeks = { week, previousWeek: previousWeek(week) };
      const rows = await repository.readWeeklyRevenue(weeks);
      const bySeller = breakdown(rows, (row) => row.seller).map(
        ([seller, sums]) => ({ seller, ...sums }),
      );
      const byState = breakdown(rows, (row) => row.state).map(
        ([state, sums]) => ({ state, ...sums }),
      );
      return {
        ...weeks,
        totalCents: bySeller.reduce((sum, entry) => sum + entry.totalCents, 0),
        previousTotalCents: bySeller.reduce(
          (sum, entry) => sum + entry.previousTotalCents,
          0,
        ),
        bySeller,
        byState,
      };
    },
    overdueCustomers,
  };
}
