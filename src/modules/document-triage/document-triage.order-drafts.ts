import type { output } from "zod";

import type { TriageReadScope } from "./document-triage.repository.js";
import type { orderImportResponseSchema } from "./document-triage.schemas.js";

export type OrderImportView = output<typeof orderImportResponseSchema>;

/**
 * The drafts made from order PDFs. The application composes it, because it
 * needs the orders and products that this module may not import.
 */
export interface DocumentOrderDrafts {
  create(request: {
    session: TriageReadScope;
    documentId: string;
    customerCode: string | undefined;
    /** Awaited right before the paid analysis; rejects over the limit. */
    beforePaidAnalysis: () => Promise<void>;
  }): Promise<OrderImportView>;
  lines(session: TriageReadScope, orderId: string): Promise<OrderImportView>;
}
