import type { output } from "zod";

import {
  addMonths,
  type CivilDate,
  monthBounds,
  monthOf,
  todayInRecife,
  type YearMonth,
} from "../../shared/time/business-date.js";
import type {
  erpCountReasons,
  monitoringMetricsResponseSchema,
} from "./monitoring-metrics.schemas.js";

export type MonitoringMetrics = output<typeof monitoringMetricsResponseSchema>;
export type ErpCountReason = (typeof erpCountReasons)[number];
/** The reasons the counting step records on a month. */
export type RecordedErpCountReason = Extract<
  ErpCountReason,
  "erp_order_listing_unordered" | "erp_order_date_missing"
>;

/** Confirmable fields of a contract proposal (D-D). */
export const CONTRACT_CONFIRMABLE_FIELDS = 9;

export interface MetricsPeriod {
  from: YearMonth;
  to: YearMonth;
}

type MonthRow<Counts> = { month: YearMonth } & Counts;

/** Aggregates per Recife month, as the database answers them. */
export interface MonitoringMetricsRows {
  portalOrders: MonthRow<{ portalOrders: number }>[];
  erpMonthCounts: MonthRow<{
    orders: number;
    withPortalReference: number;
    reason: RecordedErpCountReason | null;
  }>[];
  erpCountState: { countingStartedAt: Date; countedThrough: Date } | null;
  credit: MonthRow<{
    blockedOrders: number;
    approvedByFinance: number;
    rejectedByFinance: number;
    approvedByManager: number;
    rejectedByManager: number;
    decidedOrders: number;
  }>[];
  orderCorrections: MonthRow<{
    orderDrafts: number;
    orderFieldsExtracted: number;
    orderFieldsCorrected: number;
  }>[];
  contractCorrections: MonthRow<{
    contractsMeasured: number;
    contractFieldsCorrected: number;
    contractsNotMeasured: number;
  }>[];
  churnContacts: MonthRow<{
    contactedCustomers: number;
    returnedCustomers: number;
    stillObserving: number;
  }>[];
  pendingFinanceNow: number;
  lastErpSyncAt: Date | null;
  /** Recife date of the first stored record of each source. */
  measuredSince: {
    orders: CivilDate | null;
    orderImports: CivilDate | null;
    contractCorrections: CivilDate | null;
    churnContacts: CivilDate | null;
  };
}

export interface MonitoringMetricsRepository {
  readMetrics(
    query: MetricsPeriod & { today: CivilDate },
  ): Promise<MonitoringMetricsRows>;
}

/** The period ends after the current month in Recife. */
export class PeriodNotAvailableError extends Error {
  readonly reason = "future_month";

  constructor() {
    super("The period cannot end after the current month.");
  }
}

/** Recife keeps UTC−3 all year: a month starts at 03:00Z of its first day. */
export function recifeMonthStart(month: YearMonth): Date {
  return new Date(`${month}-01T03:00:00Z`);
}

function monthStartMs(month: YearMonth): number {
  return recifeMonthStart(month).getTime();
}

function monthsOf({ from, to }: MetricsPeriod): YearMonth[] {
  const months: YearMonth[] = [];
  for (let month = from; month <= to; month = addMonths(month, 1))
    months.push(month);
  return months;
}

/** A source covers a month that ends on or after its first record. */
function measures(since: CivilDate | null, month: YearMonth): boolean {
  return since !== null && since <= monthBounds(month).end;
}

type MonthMetrics = MonitoringMetrics["months"][number];
type PortalShare = NonNullable<MonthMetrics["portalShare"]>;
type ErpCountState = MonitoringMetricsRows["erpCountState"];
type ErpMonthCount = MonitoringMetricsRows["erpMonthCounts"][number];

/** The rows of each block, keyed by month. */
interface RowsByMonth {
  portal: Map<YearMonth, MonitoringMetricsRows["portalOrders"][number]>;
  erpCounts: Map<YearMonth, ErpMonthCount>;
  credit: Map<YearMonth, MonitoringMetricsRows["credit"][number]>;
  orderCorrections: Map<
    YearMonth,
    MonitoringMetricsRows["orderCorrections"][number]
  >;
  contractCorrections: Map<
    YearMonth,
    MonitoringMetricsRows["contractCorrections"][number]
  >;
  churn: Map<YearMonth, MonitoringMetricsRows["churnContacts"][number]>;
}

function byMonth<Row extends { month: YearMonth }>(
  rows: Row[],
): Map<YearMonth, Row> {
  return new Map(rows.map((row) => [row.month, row]));
}

/**
 * The share of the ERP orders (D-A, D-C). A month is complete only when
 * counting started before it, the count reached past its end and no problem
 * was recorded on it; one that ended before counting started has no count.
 * The first reason that applies wins, in the spec's order.
 */
function erpShareOf(
  month: YearMonth,
  portalOrders: number,
  state: ErpCountState,
  count: ErpMonthCount | undefined,
  erpOrderWrites: "on" | "off",
): PortalShare {
  const writesOff = erpOrderWrites === "off";
  const monthEndMs = monthStartMs(addMonths(month, 1));
  if (state === null || monthEndMs <= state.countingStartedAt.getTime()) {
    return {
      portalOrders,
      erpOrders: null,
      erpOrdersWithPortalReference: null,
      shareBasisPoints: null,
      erpCoverage: "unavailable",
      reason: writesOff ? "portal_writes_off" : "erp_count_not_started",
    };
  }
  const erpOrders = count?.orders ?? 0;
  const recorded = count?.reason ?? null;
  const complete =
    state.countingStartedAt.getTime() < monthStartMs(month) &&
    state.countedThrough.getTime() >= monthEndMs &&
    recorded === null;
  let reason: ErpCountReason | null = null;
  if (writesOff) reason = "portal_writes_off";
  else if (recorded !== null) reason = recorded;
  else if (!complete) reason = "erp_count_partial";
  else if (erpOrders === 0) reason = "erp_count_zero";
  else if (erpOrders < portalOrders) reason = "erp_count_below_portal";
  return {
    portalOrders,
    erpOrders,
    erpOrdersWithPortalReference: count?.withPortalReference ?? 0,
    shareBasisPoints:
      reason === null ? Math.floor((portalOrders * 10000) / erpOrders) : null,
    erpCoverage: complete ? "complete" : "partial",
    reason,
  };
}

function creditOf(
  row: MonitoringMetricsRows["credit"][number] | undefined,
): NonNullable<MonthMetrics["credit"]> {
  return {
    blockedOrders: row?.blockedOrders ?? 0,
    decisions: {
      approvedByFinance: row?.approvedByFinance ?? 0,
      rejectedByFinance: row?.rejectedByFinance ?? 0,
      approvedByManager: row?.approvedByManager ?? 0,
      rejectedByManager: row?.rejectedByManager ?? 0,
    },
    decidedOrders: row?.decidedOrders ?? 0,
  };
}

/** Null before both sources; the order fields stay null before PDF imports. */
function triageOf(
  month: YearMonth,
  rows: RowsByMonth,
  measuredSince: MonitoringMetricsRows["measuredSince"],
): MonthMetrics["triageCorrections"] {
  const ordersMeasured = measures(measuredSince.orderImports, month);
  if (!ordersMeasured && !measures(measuredSince.contractCorrections, month))
    return null;
  const orders = rows.orderCorrections.get(month);
  const contracts = rows.contractCorrections.get(month);
  const contractsMeasured = contracts?.contractsMeasured ?? 0;
  const orderCount = (value: number | undefined) =>
    ordersMeasured ? (value ?? 0) : null;
  return {
    orderDrafts: orderCount(orders?.orderDrafts),
    orderFieldsExtracted: orderCount(orders?.orderFieldsExtracted),
    orderFieldsCorrected: orderCount(orders?.orderFieldsCorrected),
    contractsMeasured,
    contractFieldsProposed: contractsMeasured * CONTRACT_CONFIRMABLE_FIELDS,
    contractFieldsCorrected: contracts?.contractFieldsCorrected ?? 0,
    contractsNotMeasured: contracts?.contractsNotMeasured ?? 0,
  };
}

function churnOf(
  row: MonitoringMetricsRows["churnContacts"][number] | undefined,
): NonNullable<MonthMetrics["churnContacts"]> {
  return {
    contactedCustomers: row?.contactedCustomers ?? 0,
    returnedCustomers: row?.returnedCustomers ?? 0,
    stillObserving: row?.stillObserving ?? 0,
  };
}

function monthMetrics(
  month: YearMonth,
  currentMonth: YearMonth,
  rows: MonitoringMetricsRows,
  byMonthRows: RowsByMonth,
  erpOrderWrites: "on" | "off",
): MonthMetrics {
  const { measuredSince } = rows;
  const ordersMeasured = measures(measuredSince.orders, month);
  return {
    month,
    coverage: month === currentMonth ? "partial" : "complete",
    portalShare: ordersMeasured
      ? erpShareOf(
          month,
          byMonthRows.portal.get(month)?.portalOrders ?? 0,
          rows.erpCountState,
          byMonthRows.erpCounts.get(month),
          erpOrderWrites,
        )
      : null,
    credit: ordersMeasured ? creditOf(byMonthRows.credit.get(month)) : null,
    triageCorrections: triageOf(month, byMonthRows, measuredSince),
    churnContacts: measures(measuredSince.churnContacts, month)
      ? churnOf(byMonthRows.churn.get(month))
      : null,
  };
}

export function createMonitoringMetricsService({
  repository,
  erpOrderWrites,
  now,
}: {
  repository: MonitoringMetricsRepository;
  erpOrderWrites: "on" | "off";
  now: () => number;
}) {
  return {
    async metrics(period?: MetricsPeriod): Promise<MonitoringMetrics> {
      const instant = now();
      const today = todayInRecife(new Date(instant));
      const currentMonth = monthOf(today);
      const lastClosed = addMonths(currentMonth, -1);
      const { from, to } = period ?? { from: lastClosed, to: lastClosed };
      if (to > currentMonth) throw new PeriodNotAvailableError();

      const rows = await repository.readMetrics({ from, to, today });
      const byMonthRows: RowsByMonth = {
        portal: byMonth(rows.portalOrders),
        erpCounts: byMonth(rows.erpMonthCounts),
        credit: byMonth(rows.credit),
        orderCorrections: byMonth(rows.orderCorrections),
        contractCorrections: byMonth(rows.contractCorrections),
        churn: byMonth(rows.churnContacts),
      };
      const state = rows.erpCountState;
      return {
        generatedAt: new Date(instant).toISOString(),
        timezone: "America/Recife",
        from,
        to,
        months: monthsOf({ from, to }).map((month) =>
          monthMetrics(month, currentMonth, rows, byMonthRows, erpOrderWrites),
        ),
        pendingFinanceNow: rows.pendingFinanceNow,
        erpCountedThrough: state?.countedThrough.toISOString() ?? null,
        lastErpSyncAt: rows.lastErpSyncAt?.toISOString() ?? null,
        measuredSince: {
          ...rows.measuredSince,
          erpOrderCount:
            state === null ? null : todayInRecife(state.countingStartedAt),
        },
      };
    },
  };
}
