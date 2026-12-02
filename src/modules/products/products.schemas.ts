import { z } from "../../shared/http/openapi-zod.js";

export const searchQuerySchema = z.object({
  search: z.string().trim().min(2).max(100).openapi({
    description:
      "Part of the product code or description, 2 to 100 characters after trimming.",
    example: "cabo",
  }),
});

const productSummarySchema = z
  .object({
    code: z.string(),
    description: z.string(),
    unit: z.string(),
    listPriceCents: z.int(),
  })
  .openapi("ProductSummary");

export const productSearchResponseSchema = z
  .object({ products: z.array(productSummarySchema) })
  .openapi("ProductSearchResult");
