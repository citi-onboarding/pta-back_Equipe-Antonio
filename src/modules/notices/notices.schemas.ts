import { z } from "../../shared/http/openapi-zod.js";

const noticeSchema = z
  .strictObject({
    kind: z.enum([
      "contract_notice",
      "contract_notice_overdue",
      "order_waiting_finance",
    ]),
    title: z.string(),
    detail: z.string(),
    referenceDate: z.iso.date(),
    link: z.string().startsWith("/"),
  })
  .openapi("Notice");

export const noticesResponseSchema = z
  .strictObject({
    asOf: z.iso
      .date()
      .openapi({ description: "Today's civil date in Recife." }),
    notices: z.array(noticeSchema).openapi({
      description:
        "Sorted by reference date, kind, and stable source identifier.",
    }),
  })
  .openapi("NoticesResponse");

export type NoticesResponse = z.output<typeof noticesResponseSchema>;
