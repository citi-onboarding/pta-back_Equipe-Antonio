import { HttpProblem } from "../../shared/http/problem.js";
import {
  type CivilDate,
  daysBetween,
  todayInRecife,
} from "../../shared/time/business-date.js";
import type {
  ChurnContact,
  ChurnContactCleared,
  ChurnRiskCustomer,
  ChurnRiskList,
  ChurnRiskQuery,
  ChurnRiskSession,
} from "./churn-risk.schemas.js";

// The provisional rule, in days since the last issued title. RN-18 counts 90
// days as a lost customer, no longer at risk; the 60 and 30 come from S3-01.
const LOST_FROM_DAYS = 90;
const HIGH_FROM_DAYS = 60;
const MEDIUM_FROM_DAYS = 30;

/** An active customer with what is known about its purchases and risk. */
export interface ChurnCustomerRow {
  customerCode: string;
  companyName: string;
  seller: string;
  segment: string;
  lastPurchaseOn: CivilDate | null;
  revenue12mCents: number;
  contactedAt: Date | null;
  score: { band: "high" | "medium" | "low"; mainReason: string } | null;
}

export interface ChurnRiskSnapshot {
  /** The date of the imported scores; null when none was imported. */
  modelScoredOn: CivilDate | null;
  customers: ChurnCustomerRow[];
}

export interface ChurnRiskRepository {
  readRisk(query: {
    asOf: CivilDate;
    /** Restricts the read to this user's portfolio. */
    sellerUserId?: string | undefined;
    seller?: string | undefined;
    segment?: string | undefined;
  }): Promise<ChurnRiskSnapshot>;
  /** False when no customer in reach has this code, so nothing was stored. */
  recordContact(contact: {
    customerCode: string;
    userId: string;
    contactedAt: Date;
    sellerUserId?: string | undefined;
  }): Promise<boolean>;
  /**
   * Clears every shown mark of the customer, keeping them stored. False when
   * no customer in reach has this code, so nothing was cleared.
   */
  clearContact(clear: {
    customerCode: string;
    userId: string;
    clearedAt: Date;
    sellerUserId?: string | undefined;
  }): Promise<boolean>;
}

type Risk = Pick<ChurnRiskCustomer, "band" | "mainReason">;

function modelRisk({ score }: ChurnCustomerRow): Risk | null {
  if (score === null || score.band === "low") return null;
  return { band: score.band, mainReason: score.mainReason };
}

function daysRisk(
  { lastPurchaseOn }: ChurnCustomerRow,
  asOf: CivilDate,
): Risk | null {
  if (lastPurchaseOn === null) return null;
  const days = daysBetween(lastPurchaseOn, asOf);
  if (days < MEDIUM_FROM_DAYS || days >= LOST_FROM_DAYS) return null;
  return {
    band: days >= HIGH_FROM_DAYS ? "high" : "medium",
    mainReason: `Sem comprar há ${String(days)} dias`,
  };
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// One answer for an unknown code and another seller's customer, so the routes
// do not tell which codes exist.
const customerNotFound = () =>
  new HttpProblem(404, "Not Found", "Customer was not found.");

// Highest risk first: band, oldest purchase (none last), larger revenue, code.
function compareRisk(a: ChurnRiskCustomer, b: ChurnRiskCustomer): number {
  const noPurchase = "9999-12-31";
  return (
    Number(a.band !== "high") - Number(b.band !== "high") ||
    compareText(
      a.lastPurchaseOn ?? noPurchase,
      b.lastPurchaseOn ?? noPurchase,
    ) ||
    b.revenue12mCents - a.revenue12mCents ||
    compareText(a.customerCode, b.customerCode)
  );
}

export function createChurnRiskService(
  repository: ChurnRiskRepository,
  now: () => Date,
) {
  return {
    async list(
      session: ChurnRiskSession,
      { seller, segment, band }: ChurnRiskQuery,
    ): Promise<ChurnRiskList> {
      const asOf = todayInRecife(now());
      const { modelScoredOn, customers } = await repository.readRisk({
        asOf,
        sellerUserId: session.role === "SELLER" ? session.id : undefined,
        seller,
        segment,
      });
      // Any imported score switches the whole list to the model.
      const fromModel = modelScoredOn !== null;
      const atRisk = customers.flatMap((row): ChurnRiskCustomer[] => {
        const risk = fromModel ? modelRisk(row) : daysRisk(row, asOf);
        if (risk === null) return [];
        return [
          {
            customerCode: row.customerCode,
            companyName: row.companyName,
            seller: row.seller,
            segment: row.segment,
            ...risk,
            lastPurchaseOn: row.lastPurchaseOn,
            revenue12mCents: row.revenue12mCents,
            contactedAt: row.contactedAt?.toISOString() ?? null,
          },
        ];
      });
      const high = atRisk.filter((entry) => entry.band === "high").length;
      return {
        asOf,
        source: fromModel ? "model" : "days_rule",
        scoredOn: modelScoredOn ?? asOf,
        counts: { high, medium: atRisk.length - high },
        customers: atRisk
          .filter((entry) => band === undefined || entry.band === band)
          .sort(compareRisk),
      };
    },

    async recordContact(
      session: ChurnRiskSession,
      customerCode: string,
    ): Promise<ChurnContact> {
      const contactedAt = now();
      const recorded = await repository.recordContact({
        customerCode,
        userId: session.id,
        contactedAt,
        sellerUserId: session.role === "SELLER" ? session.id : undefined,
      });
      if (!recorded) throw customerNotFound();
      return { customerCode, contactedAt: contactedAt.toISOString() };
    },

    /** Idempotent: a customer in reach with nothing marked answers the same. */
    async clearContact(
      session: ChurnRiskSession,
      customerCode: string,
    ): Promise<ChurnContactCleared> {
      const found = await repository.clearContact({
        customerCode,
        userId: session.id,
        clearedAt: now(),
        sellerUserId: session.role === "SELLER" ? session.id : undefined,
      });
      if (!found) throw customerNotFound();
      return { customerCode, contactedAt: null };
    },
  };
}
