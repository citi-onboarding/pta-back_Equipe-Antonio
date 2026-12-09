import { z } from "../../shared/http/openapi-zod.js";
import { isYearMonth } from "../../shared/time/business-date.js";

/** The first month any portal metric can cover. */
export const FIRST_METRICS_MONTH = "2025-01";
/** The longest period one request may ask for. */
export const MAX_METRICS_MONTHS = 12;

const yearMonthSchema = z
  .string()
  .refine(isYearMonth, {
    message: "The month must be a YYYY-MM month from 01 to 12.",
  })
  .openapi({ pattern: "^\\d{4}-(0[1-9]|1[0-2])$", example: "2026-11" });

const civilDateSchema = z
  .string()
  .openapi({ format: "date", example: "2026-12-07" });
const instantSchema = z
  .string()
  .openapi({ format: "date-time", example: "2026-12-09T12:00:00.000Z" });
const countSchema = z.number().int().nonnegative();

function monthsIn(from: string, to: string): number {
  const [fromYear = 0, fromMonth = 0] = from.split("-").map(Number);
  const [toYear = 0, toMonth = 0] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1;
}

export const monitoringMetricsQuerySchema = z
  .strictObject({
    from: yearMonthSchema.optional().openapi({
      description:
        "First month of the period, on Recife's calendar. Give both from and to, or neither for the last closed month.",
    }),
    to: yearMonthSchema.optional().openapi({
      description:
        "Last month of the period, not after the current month in Recife.",
    }),
  })
  .refine((query) => (query.from === undefined) === (query.to === undefined), {
    message: "Give both from and to, or neither.",
    abort: true,
  })
  .refine(
    ({ from, to }) =>
      from === undefined || to === undefined || from >= FIRST_METRICS_MONTH,
    { message: `The period cannot start before ${FIRST_METRICS_MONTH}.` },
  )
  .refine(
    ({ from, to }) => from === undefined || to === undefined || from <= to,
    {
      message: "from must not be after to.",
    },
  )
  .refine(
    ({ from, to }) =>
      from === undefined ||
      to === undefined ||
      from > to ||
      monthsIn(from, to) <= MAX_METRICS_MONTHS,
    {
      message: `The period cannot span more than ${String(MAX_METRICS_MONTHS)} months.`,
    },
  );

export const erpCountReasons = [
  "portal_writes_off",
  "erp_count_not_started",
  "erp_order_listing_unordered",
  "erp_order_date_missing",
  "erp_count_partial",
  "erp_count_zero",
  "erp_count_below_portal",
] as const;

const portalShareSchema = z.object({
  portalOrders: countSchema.openapi({
    description:
      "Distinct portal orders the ERP accepted in the month (an accepted send in the order history). A send repeated after an error counts once; sending, uncertain or only approved orders do not count.",
  }),
  erpOrders: countSchema.nullable().openapi({
    description:
      "ERP orders counted for the month, or null when the month ended before counting started.",
  }),
  erpOrdersWithPortalReference: countSchema.nullable().openapi({
    description:
      "How many of the counted ERP orders carry a portal reference, or null with erpOrders.",
  }),
  shareBasisPoints: z.number().int().nonnegative().nullable().openapi({
    description:
      "floor(portalOrders × 10000 ÷ erpOrders), 5000 = 50%. Null, with a reason, whenever the ERP count is not complete, is 0 or is below portalOrders, or order sending is off.",
  }),
  erpCoverage: z.enum(["complete", "partial", "unavailable"]).openapi({
    description:
      "complete: counting started before the month and reached past its end with no problem. unavailable: the month ended before counting started. partial: anything else.",
  }),
  reason: z.enum(erpCountReasons).nullable().openapi({
    description:
      "Why shareBasisPoints is null, the first that applies in this order: portal_writes_off, erp_count_not_started, erp_order_listing_unordered, erp_order_date_missing, erp_count_partial, erp_count_zero, erp_count_below_portal. Null when the share is given.",
  }),
});

const creditSchema = z.object({
  blockedOrders: countSchema.openapi({
    description:
      "Distinct orders that entered CREDIT_BLOCKED in the month: blocked by the credit limit alone, the only block the order history records. A block with any other reason (overdue titles, inactive customer) keeps the draft, records nothing and is not counted.",
  }),
  decisions: z
    .object({
      approvedByFinance: countSchema,
      rejectedByFinance: countSchema,
      approvedByManager: countSchema,
      rejectedByManager: countSchema,
    })
    .openapi({
      description:
        "Finance decisions of the month, one per decision event, by the decider's current role.",
    }),
  decidedOrders: countSchema.openapi({
    description: "Distinct orders with at least one decision in the month.",
  }),
});

const triageCorrectionsSchema = z.object({
  orderDrafts: countSchema.nullable().openapi({
    description:
      "Orders made from a PDF whose first exit from draft happened in the month; null before PDF order imports existed.",
  }),
  orderFieldsExtracted: countSchema.nullable().openapi({
    description:
      "2 per extracted line with a product (product and quantity) of those orders; null with orderDrafts.",
  }),
  orderFieldsCorrected: countSchema.nullable().openapi({
    description:
      "2 per extracted line whose product is no longer in the order, 1 when only its quantity differs; null with orderDrafts.",
  }),
  contractsMeasured: countSchema.openapi({
    description:
      "Contract proposals confirmed in the month with their corrections recorded.",
  }),
  contractFieldsProposed: countSchema.openapi({
    description: "9 confirmable fields per measured contract.",
  }),
  contractFieldsCorrected: countSchema.openapi({
    description:
      "Confirmed fields that differ from the proposal, a field proposed empty and filled included.",
  }),
  contractsNotMeasured: countSchema.openapi({
    description:
      "Proposals confirmed in the month before corrections were recorded.",
  }),
});

const churnContactsSchema = z.object({
  contactedCustomers: countSchema.openapi({
    description: "Distinct customers with a churn contact in the month.",
  }),
  returnedCustomers: countSchema.openapi({
    description:
      "Of those, customers with a billed title issued on a Recife date after their first contact in the month and within 90 days of it. A purchase after the contact, not caused by it.",
  }),
  stillObserving: countSchema.openapi({
    description:
      "Contacted customers without such a title whose 90 days have not ended.",
  }),
});

export const monitoringMetricsResponseSchema = z
  .object({
    generatedAt: instantSchema,
    timezone: z.literal("America/Recife"),
    from: yearMonthSchema,
    to: yearMonthSchema,
    months: z.array(
      z.object({
        month: yearMonthSchema,
        coverage: z.enum(["complete", "partial"]).openapi({
          description: "partial for the current month, which has not ended.",
        }),
        portalShare: portalShareSchema.nullable().openapi({
          description: "Null for a month that ended before orders existed.",
        }),
        credit: creditSchema.nullable().openapi({
          description: "Null for a month that ended before orders existed.",
        }),
        triageCorrections: triageCorrectionsSchema.nullable().openapi({
          description:
            "Null for a month that ended before PDF order imports and contract corrections existed.",
        }),
        churnContacts: churnContactsSchema.nullable().openapi({
          description:
            "Null for a month that ended before the first churn contact.",
        }),
      }),
    ),
    pendingFinanceNow: countSchema.openapi({
      description:
        "Orders awaiting finance at the time of the request, apart from the months.",
    }),
    erpCountedThrough: instantSchema.nullable().openapi({
      description:
        "How far the ERP order count reached (the date of the denominator), or null before counting started.",
    }),
    lastErpSyncAt: instantSchema.nullable().openapi({
      description: "The last successful synchronization round, or null.",
    }),
    measuredSince: z
      .object({
        orders: civilDateSchema.nullable(),
        erpOrderCount: civilDateSchema.nullable(),
        orderImports: civilDateSchema.nullable(),
        contractCorrections: civilDateSchema.nullable(),
        churnContacts: civilDateSchema.nullable(),
      })
      .openapi({
        description:
          "Recife date of the first stored record of each source, or null when it has none. No past is reconstructed.",
      }),
  })
  .openapi("MonitoringMetrics");
