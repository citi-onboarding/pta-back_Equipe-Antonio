import { z } from "../../shared/http/openapi-zod.js";
import {
  isCivilDate,
  isMonday,
  isYearMonth,
} from "../../shared/time/business-date.js";

export const weeklyRevenueQuerySchema = z.object({
  weekStart: z
    .string()
    .refine(isCivilDate, {
      message: "weekStart must be a YYYY-MM-DD date.",
      abort: true,
    })
    .refine(isMonday, { message: "weekStart must be a Monday." })
    .optional()
    .openapi({
      description:
        "Monday that starts a closed week, in Recife time. Defaults to the last closed week.",
      example: "2026-11-23",
    }),
});

const civilDateSchema = z
  .string()
  .openapi({ format: "date", example: "2026-11-23" });
const centsSchema = z.number().int();

const businessWeekSchema = z
  .object({ start: civilDateSchema, end: civilDateSchema })
  .openapi("BusinessWeek");

export const weeklyRevenueResponseSchema = z
  .object({
    week: businessWeekSchema,
    previousWeek: businessWeekSchema,
    totalCents: centsSchema,
    previousTotalCents: centsSchema,
    bySeller: z.array(
      z.object({
        seller: z.string().openapi({
          description: "The customer's seller as copied from the ERP.",
        }),
        totalCents: centsSchema,
        previousTotalCents: centsSchema,
      }),
    ),
    byState: z.array(
      z.object({
        state: z.string(),
        totalCents: centsSchema,
        previousTotalCents: centsSchema,
      }),
    ),
    bySellerAndState: z
      .array(
        z.object({
          seller: z.string().openapi({
            description: "The customer's seller as copied from the ERP.",
          }),
          state: z.string(),
          totalCents: centsSchema,
          previousTotalCents: centsSchema,
        }),
      )
      .openapi({
        description:
          "Revenue crossed by seller and state: one entry per pair with revenue in either week, by totalCents descending, then seller and state ascending. Each seller's entries add up to that seller's bySeller entry and each state's entries to that state's byState entry.",
      }),
  })
  .openapi("WeeklyRevenue");

export const overdueCustomersResponseSchema = z
  .object({
    asOf: civilDateSchema,
    customers: z.array(
      z.object({
        customerCode: z.string(),
        companyName: z.string(),
        seller: z.string(),
        state: z.string(),
        overdueCents: centsSchema,
        maxDaysOverdue: z.number().int(),
        receivables: z.array(
          z.object({
            number: z.number().int(),
            amountCents: centsSchema,
            dueOn: civilDateSchema,
            daysOverdue: z.number().int(),
          }),
        ),
      }),
    ),
  })
  .openapi("OverdueCustomers");

const yearMonthSchema = z
  .string()
  .refine(isYearMonth, {
    message: "month must be a YYYY-MM month from 01 to 12.",
  })
  .openapi({ pattern: "^\\d{4}-(0[1-9]|1[0-2])$", example: "2026-03" });

export const monthlyRevenueParamsSchema = z.object({
  month: yearMonthSchema.openapi({
    description:
      "Month on Recife's calendar, from the first covered month (see coverageStart in the series) to the current month.",
    example: "2026-03",
  }),
});

export const monthlyRevenueResponseSchema = z
  .object({
    currentMonth: yearMonthSchema.openapi({
      description: "The current month on Recife's calendar.",
      example: "2026-12",
    }),
    currentMonthPartial: z.boolean().openapi({
      description:
        "Always true: the current month has not closed yet, so its total grows until it ends.",
    }),
    coverageStart: civilDateSchema.openapi({
      description:
        "The first day the loaded receivables cover: the issue date of the earliest loaded spreadsheet receivable before 2026-10-01, or 2026-10-01 without spreadsheet history, never before 2025-01-01. With spreadsheet history it is the date that bounds the weekly revenue; without it, the week waits for 2026-10-12 to compare only ERP weeks, while the month starts on 2026-10-01, a first day. A month is covered when it ends on or after this date; the month that holds it sums only the days from it on.",
      example: "2025-01-06",
    }),
    historyPending: z.number().int().nonnegative().nullable().openapi({
      description:
        "Titles left pending by the latest completed history load (pending lines of the spreadsheet receivables file, titulos.csv; customer and order lines do not count), or null when no load has completed. Months before 2026-10 can be lower than the spreadsheets while titles are pending.",
      example: 12,
    }),
    months: z.array(
      z.object({
        month: yearMonthSchema,
        totalCents: centsSchema.nullable().openapi({
          description:
            "Revenue of the month. Null for a month before coverageStart (one that ends before it), whose receivables are not loaded; 0 for a covered month without receivables.",
        }),
        previousYearCents: centsSchema.nullable().openapi({
          description:
            "Revenue of the same month one year earlier, or null when that month is before 2025-01 or is not covered.",
        }),
      }),
    ),
  })
  .openapi("MonthlyRevenue");

export const monthlyRevenueDetailResponseSchema = z
  .object({
    month: yearMonthSchema,
    totalCents: centsSchema,
    bySeller: z
      .array(
        z.object({
          seller: z.string().openapi({
            description: "The customer's seller as copied from the ERP.",
          }),
          totalCents: centsSchema,
        }),
      )
      .openapi({
        description:
          "Sellers whose receivables in the month add up to a non-zero amount, by amount descending and then by name, adding up to totalCents. An entry can be negative when an ERP reversal outweighs the month's receivables.",
      }),
    byCategory: z
      .array(
        z.object({
          category: z.string().openapi({
            description:
              'Product category from the ERP copy, or "Sem categoria" for a receivable without items or with a product missing from the copy.',
          }),
          totalCents: centsSchema,
        }),
      )
      .nullable()
      .openapi({
        description:
          "Each spreadsheet receivable split among the categories of its order items, in whole cents, adding up to totalCents. Null for months from 2026-10: the portal does not copy ERP order items, so only months of the spreadsheet history have categories.",
      }),
  })
  .openapi("MonthlyRevenueDetail");
