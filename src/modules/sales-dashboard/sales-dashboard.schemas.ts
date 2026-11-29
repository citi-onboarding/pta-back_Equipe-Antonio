import { z } from "../../shared/http/openapi-zod.js";
import { isCivilDate, isMonday } from "../../shared/time/business-date.js";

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
