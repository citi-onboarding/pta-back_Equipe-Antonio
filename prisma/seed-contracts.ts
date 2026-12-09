import type { Prisma } from "../src/shared/database/generated/client.js";
import { addDays } from "../src/shared/time/business-date.js";

export interface SeedContract {
  number: string;
  customerCode: string;
  startsOn: string;
  endsOn: string;
  noticeDays: number;
  autoRenewal: boolean;
  paymentTermsDays: number;
  minimumMonthlyCents: number;
  hasAmendment: boolean;
}

// Fictional demo contracts. Dates are offsets from the seed day, and every seed
// run rewrites them, so the four situations (with a 30-day warning window) are
// visible on the day the seed last ran. Nothing here comes from a real contract.
const demoContracts: {
  code: string;
  endsInDays: number;
  notice: number;
  renews: boolean;
  amended: boolean;
  minimumCents?: number;
}[] = [
  // Ended yesterday: expired.
  { code: "C0001", endsInDays: -1, notice: 30, renews: false, amended: false },
  // Notice deadline 10 days ago, still in force: notice_overdue.
  { code: "C0002", endsInDays: 20, notice: 30, renews: false, amended: false },
  // Notice deadline in 10 days, with an amendment: notify_by.
  { code: "C0003", endsInDays: 40, notice: 30, renews: false, amended: true },
  // Notice deadline in 170 days, auto-renewal: on_track.
  { code: "C0004", endsInDays: 200, notice: 30, renews: true, amended: false },
  // Notice deadline in 45 days and a monthly minimum of BRL 70,000.00: notify_by
  // only through the 60-day window of contracts above BRL 50,000.00.
  {
    code: "C0005",
    endsInDays: 75,
    notice: 30,
    renews: false,
    amended: false,
    minimumCents: 7_000_000,
  },
  // Notice deadline in 25 days, amendment and auto-renewal: notify_by.
  { code: "C0006", endsInDays: 55, notice: 30, renews: true, amended: true },
];

/** The 6 demo contracts for the seed day, a civil date as `YYYY-MM-DD`. */
export function buildSeedContracts(today: string): SeedContract[] {
  return demoContracts.map((contract, index) => ({
    number: `DEMO-${String(index + 1).padStart(3, "0")}`,
    customerCode: contract.code,
    startsOn: addDays(today, -400),
    endsOn: addDays(today, contract.endsInDays),
    noticeDays: contract.notice,
    autoRenewal: contract.renews,
    paymentTermsDays: 28,
    minimumMonthlyCents: contract.minimumCents ?? (index + 1) * 100_000,
    hasAmendment: contract.amended,
  }));
}

/**
 * Writes the demo contracts for the ERP customers C0001 to C0006 inside the
 * caller's transaction, replacing every term of an existing demo contract.
 * It creates no customer: when any of them is missing it throws before writing
 * a contract.
 */
export async function seedDemoContracts(
  transaction: Prisma.TransactionClient,
  today: string,
): Promise<void> {
  const contracts = buildSeedContracts(today);
  const codes = contracts.map((contract) => contract.customerCode);
  const found = await transaction.customer.findMany({
    where: { erpCode: { in: codes } },
    select: { erpCode: true },
  });
  const missing = codes.length - found.length;
  if (missing > 0) {
    throw new Error(
      `Demo contracts need ERP customers C0001 to C0006; ${String(missing)} are missing. Run pnpm sync:erp before pnpm db:seed.`,
    );
  }

  // Keyed by the fixed DEMO- numbers, so no other contract is ever reached.
  for (const contract of contracts) {
    const terms = {
      ...contract,
      startsOn: new Date(`${contract.startsOn}T00:00:00Z`),
      endsOn: new Date(`${contract.endsOn}T00:00:00Z`),
    };
    await transaction.contract.upsert({
      where: { number: contract.number },
      update: terms,
      create: terms,
    });
  }
}
