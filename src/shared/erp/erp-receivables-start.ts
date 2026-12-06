import type { CivilDate } from "../time/business-date.js";

/**
 * First issue date of the receivables the ERP publishes (RN-17). Earlier
 * titles exist only in the spreadsheet history. The submission credit, the
 * finance queue and the revenue all cut at this date, so they keep one copy of
 * it.
 */
export const ERP_RECEIVABLES_START: CivilDate = "2026-10-01";
