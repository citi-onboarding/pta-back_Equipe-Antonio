import type { Role } from "../../shared/database/generated/enums.js";
import {
  addDays,
  addMonths,
  type BusinessWeek,
  type CivilDate,
  daysBetween,
  isMonday,
  lastClosedWeek,
  type MonthBounds,
  monthBounds,
  monthOf,
  previousWeek,
  todayInRecife,
  weekStartingOn,
  type YearMonth,
} from "../../shared/time/business-date.js";

/**
 * First day of receivables published by the ERP. Revenue takes earlier issue
 * dates from the spreadsheet history and later ones from the ERP (RN-17).
 */
export const ERP_RECEIVABLES_START: CivilDate = "2026-10-01";

/** First Monday on or after a date. */
function mondayOnOrAfter(date: CivilDate): CivilDate {
  let monday = date;
  while (!isMonday(monday)) monday = addDays(monday, 1);
  return monday;
}

/**
 * First week whose previous week starts on or after the ERP start
 * (2026-10-12). Without spreadsheet history, earlier weeks would sum or
 * compare with the partial week that starts on Thursday 2026-10-01.
 */
const FIRST_ERP_ONLY_WEEK_START = addDays(
  mondayOnOrAfter(ERP_RECEIVABLES_START),
  7,
);

/**
 * Spreadsheet receivables file as the history load records it in
 * `history_load_counts.source_file` (the file the release procedure loads).
 * Only its pending lines are pending titles, which lower the revenue.
 */
export const HISTORY_RECEIVABLES_FILE = "titulos.csv";

/** First month of the monthly revenue series (US-015: since January 2025). */
export const MONTHLY_REVENUE_START: YearMonth = "2025-01";

export interface MonthRevenueRow {
  month: YearMonth;
  totalCents: number;
}

/** Category of a receivable without items or with a product missing from the local copy. */
export const UNCATEGORIZED = "Sem categoria";

export interface SellerRevenueRow {
  seller: string;
  totalCents: number;
}

/** One receivable of a spreadsheet month and one category of its order items. */
export interface CategoryShareRow {
  number: number;
  amountCents: number;
  /** Null without items or for a product missing from the local copy. */
  category: string | null;
  /** The order items total in that category; 0 without items. */
  itemCents: number;
}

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
  /** Earliest issue date among the loaded spreadsheet receivables, or null when none is loaded. */
  readEarliestHistoryIssueDate(): Promise<CivilDate | null>;
  /** Revenue of each month with receivables inside the period, under the weekly rule. */
  readMonthlyRevenue(period: MonthBounds): Promise<MonthRevenueRow[]>;
  /**
   * Revenue by the seller at the Recife issue date of each title (the current
   * seller without a recorded transfer) inside the period and, with
   * `categories`, the receivables of the period with the categories of their
   * spreadsheet order items, both from the same data.
   */
  readMonthDetail(
    period: MonthBounds,
    options: { categories: boolean },
  ): Promise<MonthDetailRows>;
  /** Pending titles of the latest completed history load, or null without one. */
  readHistoryPending(): Promise<number | null>;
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

export interface MonthlyRevenue {
  currentMonth: YearMonth;
  currentMonthPartial: boolean;
  /** First day the loaded receivables cover; earlier months are not covered. */
  coverageStart: CivilDate;
  historyPending: number | null;
  months: {
    month: YearMonth;
    /** Null for a month that ends before `coverageStart`. */
    totalCents: number | null;
    /** Null before 2025-01 or for a month that is not covered. */
    previousYearCents: number | null;
  }[];
}

export interface MonthlyRevenueDetail {
  month: YearMonth;
  totalCents: number;
  bySeller: { seller: string; totalCents: number }[];
  /** Null for a month that does not end before the ERP start. */
  byCategory: { category: string; totalCents: number }[] | null;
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

/**
 * A database or BigInt sum as a JSON number. A sum beyond 2^53 − 1 throws,
 * so the client gets a generic 500 instead of an inexact figure.
 */
export function exactInteger(value: bigint): number {
  const integer = Number(value);
  if (!Number.isSafeInteger(integer))
    throw new RangeError("A sum exceeds the safe integer range.");
  return integer;
}

/**
 * Entries with a non-zero sum, by amount descending and then by name. A
 * negative sum (an ERP reversal) is kept, so the entries add up to the month.
 */
function withRevenueByAmount<Entry extends { totalCents: number }>(
  entries: Entry[],
  nameOf: (entry: Entry) => string,
): Entry[] {
  return entries
    .filter((entry) => entry.totalCents !== 0)
    .sort(
      (a, b) =>
        b.totalCents - a.totalCents || compareNames(nameOf(a), nameOf(b)),
    );
}

/**
 * Splits each receivable among the categories of its order items, in
 * proportion to each category's item total and in whole cents. The cents left
 * by rounding down go to the receivable's largest category (the first by name
 * on a tie), so the parts of each receivable add up to its amount. A
 * receivable without items, or whose items total zero, is uncategorized.
 * BigInt keeps amount × items exact beyond 2^53.
 */
function splitByCategory(shares: CategoryShareRow[]): Map<string, bigint> {
  const receivables = new Map<
    number,
    { amountCents: bigint; items: Map<string, bigint> }
  >();
  for (const share of shares) {
    const receivable = receivables.get(share.number) ?? {
      amountCents: BigInt(share.amountCents),
      items: new Map<string, bigint>(),
    };
    const category = share.category ?? UNCATEGORIZED;
    receivable.items.set(
      category,
      (receivable.items.get(category) ?? 0n) + BigInt(share.itemCents),
    );
    receivables.set(share.number, receivable);
  }
  const totals = new Map<string, bigint>();
  const add = (category: string, cents: bigint) => {
    totals.set(category, (totals.get(category) ?? 0n) + cents);
  };
  for (const { amountCents, items } of receivables.values()) {
    const itemsTotal = [...items.values()].reduce((sum, c) => sum + c, 0n);
    const [largest] = [...items.entries()].sort(([nameA, a], [nameB, b]) =>
      a === b ? compareNames(nameA, nameB) : a > b ? -1 : 1,
    );
    if (itemsTotal <= 0n || largest === undefined) {
      add(UNCATEGORIZED, amountCents);
      continue;
    }
    let allocated = 0n;
    for (const [category, cents] of items) {
      const part = (amountCents * cents) / itemsTotal;
      allocated += part;
      add(category, part);
    }
    add(largest[0], amountCents - allocated);
  }
  return totals;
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

export interface MonthDetailRows {
  sellers: SellerRevenueRow[];
  /** Null when categories were not asked for. */
  shares: CategoryShareRow[] | null;
}

export class MonthNotAvailableError extends Error {
  readonly reason = "not_covered";
}

export function createSalesDashboardService({
  repository,
  now,
}: {
  repository: SalesDashboardRepository;
  now: () => number;
}) {
  /**
   * The first loaded spreadsheet receivable before the ERP start, or null
   * when none is loaded.
   */
  async function historyStart(): Promise<CivilDate | null> {
    const earliest = await repository.readEarliestHistoryIssueDate();
    return earliest !== null && earliest < ERP_RECEIVABLES_START
      ? earliest
      : null;
  }

  /**
   * First day the loaded receivables cover: the first spreadsheet
   * receivable (the weekly bound with history), or the ERP start without
   * history, a first day, so no ERP-only offset like the week's is needed;
   * never before the series starts. A month is covered when its
   * last day is on or after it, so the month that holds it shows a partial
   * sum, like the week of the first loaded receivable.
   */
  async function monthlyCoverageStart(): Promise<CivilDate> {
    const seriesStart = monthBounds(MONTHLY_REVENUE_START).start;
    const start = (await historyStart()) ?? ERP_RECEIVABLES_START;
    return start < seriesStart ? seriesStart : start;
  }

  async function selectWeek(
    weekStart: CivilDate | undefined,
  ): Promise<BusinessWeek> {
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
    const start = await historyStart();
    if (start === null) {
      if (week.start < FIRST_ERP_ONLY_WEEK_START)
        throw new WeekNotAvailableError(
          "not_covered",
          `Revenue is available only for weeks starting on or after ${FIRST_ERP_ONLY_WEEK_START}.`,
        );
    } else if (week.end < start)
      throw new WeekNotAvailableError(
        "not_covered",
        `Revenue is available only for weeks that end on or after ${start}.`,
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
      const week = await selectWeek(weekStart);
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
    async monthlyRevenue(): Promise<MonthlyRevenue> {
      const currentMonth = monthOf(todayInRecife(new Date(now())));
      const [rows, historyPending, coverageStart] = await Promise.all([
        repository.readMonthlyRevenue({
          start: monthBounds(MONTHLY_REVENUE_START).start,
          end: monthBounds(currentMonth).end,
        }),
        repository.readHistoryPending(),
        monthlyCoverageStart(),
      ]);
      const totals = new Map(rows.map((row) => [row.month, row.totalCents]));
      // A month without loaded receivables is null, never a zero revenue.
      const totalOf = (month: YearMonth): number | null =>
        month >= MONTHLY_REVENUE_START &&
        monthBounds(month).end >= coverageStart
          ? (totals.get(month) ?? 0)
          : null;
      const months: MonthlyRevenue["months"] = [];
      for (
        let month = MONTHLY_REVENUE_START;
        month <= currentMonth;
        month = addMonths(month, 1)
      )
        months.push({
          month,
          totalCents: totalOf(month),
          previousYearCents: totalOf(addMonths(month, -12)),
        });
      // The current month is still running, so it is always partial.
      return {
        currentMonth,
        currentMonthPartial: true,
        coverageStart,
        historyPending,
        months,
      };
    },
    async monthlyRevenueDetail(
      month: YearMonth,
    ): Promise<MonthlyRevenueDetail> {
      const currentMonth = monthOf(todayInRecife(new Date(now())));
      const coverageStart = await monthlyCoverageStart();
      const period = monthBounds(month);
      // The coverage never starts before 2025-01-01, so this also refuses
      // the months before the series.
      if (month > currentMonth || period.end < coverageStart)
        throw new MonthNotAvailableError(
          `Revenue is available only for months from ${monthOf(coverageStart)} to ${currentMonth}.`,
        );
      // Categories come from spreadsheet order items; ERP items are not copied.
      const fromHistory = period.end < ERP_RECEIVABLES_START;
      const { sellers: sellerRows, shares } = await repository.readMonthDetail(
        period,
        { categories: fromHistory },
      );
      const bySeller = withRevenueByAmount(
        sellerRows.map(({ seller, totalCents }) => ({ seller, totalCents })),
        (entry) => entry.seller,
      );
      const totalCents = bySeller.reduce(
        (sum, entry) => sum + entry.totalCents,
        0,
      );
      if (shares === null)
        return { month, totalCents, bySeller, byCategory: null };
      const byCategory = withRevenueByAmount(
        [...splitByCategory(shares)].map(([category, cents]) => ({
          category,
          totalCents: exactInteger(cents),
        })),
        (entry) => entry.category,
      );
      // Two reads can see different data if a load commits between them.
      if (
        byCategory.reduce((sum, entry) => sum + entry.totalCents, 0) !==
        totalCents
      )
        throw new Error(
          "The month breakdowns do not add up to the same total.",
        );
      return { month, totalCents, bySeller, byCategory };
    },
    overdueCustomers,
  };
}
