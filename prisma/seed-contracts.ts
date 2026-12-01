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

// Fictional demo contracts. Dates are offsets from the seed day, so the four
// situations (with a 30-day warning window) are visible whenever the seed runs.
// Nothing here comes from a real contract.
const demoContracts = [
  // Ended yesterday: expired.
  { code: "C0001", endsInDays: -1, notice: 30, renews: false, amended: false },
  // Notice deadline 10 days ago, still in force: notice_overdue.
  { code: "C0002", endsInDays: 20, notice: 30, renews: false, amended: false },
  // Notice deadline in 10 days, with an amendment: notify_by.
  { code: "C0003", endsInDays: 40, notice: 30, renews: false, amended: true },
  // Notice deadline in 170 days, auto-renewal: on_track.
  { code: "C0004", endsInDays: 200, notice: 30, renews: true, amended: false },
  // Notice deadline in 45 days: on_track.
  { code: "C0005", endsInDays: 75, notice: 30, renews: false, amended: false },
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
    minimumMonthlyCents: (index + 1) * 100_000,
    hasAmendment: contract.amended,
  }));
}
