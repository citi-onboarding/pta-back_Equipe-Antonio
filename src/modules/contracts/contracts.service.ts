import {
  addDays,
  daysBetween,
  todayInRecife,
  type CivilDate,
} from "../../shared/time/business-date.js";

export type ContractSituation =
  | "on_track"
  | "notify_by"
  | "notice_overdue"
  | "expired"
  | "renewed_automatically";

export interface ContractTerms {
  endsOn: CivilDate;
  noticeDays: number;
  autoRenewal: boolean;
  hasAmendment: boolean;
}

export interface ContractDescription {
  noticeDeadline: CivilDate;
  situation: ContractSituation;
}

/**
 * Notice deadline and situation of a contract on a Recife civil day (RN-11, US-021).
 *
 * Decision D-ENDS-ON: `endsOn` is the LAST day of validity (the end of the most recent
 * amendment, when there is one). On that day the contract is still in force; it is
 * expired only when `today` is after it. Auto-renewal changes that final
 * situation, but not the recorded end or the notice deadline.
 */
export function describeContract(
  contract: ContractTerms,
  today: CivilDate,
  warningDays: number,
): ContractDescription {
  const noticeDeadline = addDays(contract.endsOn, -contract.noticeDays);
  return {
    noticeDeadline,
    situation: situationOf(
      contract.endsOn,
      noticeDeadline,
      today,
      warningDays,
      contract.autoRenewal,
    ),
  };
}

function situationOf(
  endsOn: CivilDate,
  noticeDeadline: CivilDate,
  today: CivilDate,
  warningDays: number,
  autoRenewal: boolean,
): ContractSituation {
  if (today > endsOn) {
    return autoRenewal ? "renewed_automatically" : "expired";
  }
  if (noticeDeadline < today) return "notice_overdue";
  if (daysBetween(today, noticeDeadline) <= warningDays) return "notify_by";
  return "on_track";
}

export interface ContractCustomer {
  code: string;
  companyName: string;
}

export interface ContractRow extends ContractTerms {
  number: string;
  customer: ContractCustomer;
}

export interface ContractsRepository {
  listContracts(): Promise<ContractRow[]>;
}

export interface ContractListItem extends ContractDescription {
  number: string;
  customer: ContractCustomer;
  endsOn: CivilDate;
  hasAmendment: boolean;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

export function createContractsService(
  repository: ContractsRepository,
  now: () => Date,
  warningDays: number,
) {
  return {
    async list(): Promise<{ asOf: CivilDate; contracts: ContractListItem[] }> {
      const asOf = todayInRecife(now());
      const rows = await repository.listContracts();

      // Pick the documented fields so nothing else a repository returns can leak.
      const contracts = rows.map((row) => ({
        number: row.number,
        customer: {
          code: row.customer.code,
          companyName: row.customer.companyName,
        },
        endsOn: row.endsOn,
        ...describeContract(row, asOf, warningDays),
        hasAmendment: row.hasAmendment,
      }));

      // Nearest deadline first (past deadlines are the most urgent), then by number.
      contracts.sort(
        (left, right) =>
          compareText(left.noticeDeadline, right.noticeDeadline) ||
          compareText(left.number, right.number),
      );

      return { asOf, contracts };
    },
  };
}
