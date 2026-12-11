import {
  createContractsRepository,
  listSellerContracts,
} from "../modules/contracts/contracts.repository.js";
import { describeContract } from "../modules/contracts/contracts.service.js";
import { createNoticesRouter } from "../modules/notices/notices.router.js";
import {
  createNoticesService,
  type ContractNoticeSource,
} from "../modules/notices/notices.service.js";
import { readWaitingFinanceOrders } from "../modules/orders/orders-approval.repository.js";
import type { Database } from "../shared/database/create-database.js";

export function createNoticesHttp(
  database: Database,
  warningDays: number,
  now = () => new Date(),
) {
  const contracts = createContractsRepository(database);
  return createNoticesRouter(
    createNoticesService(
      {
        async contracts(viewer, asOf) {
          const rows =
            viewer.role === "SELLER"
              ? await listSellerContracts(database, viewer.userId)
              : await contracts.listContracts();
          return rows.flatMap((row): ContractNoticeSource[] => {
            const { noticeDeadline, situation } = describeContract(
              row,
              asOf,
              warningDays,
            );
            if (situation !== "notify_by" && situation !== "notice_overdue")
              return [];
            // S3-45-A3: a stored notice deadline before the first day of
            // validity is an anomaly; show it only once the contract starts.
            if (asOf < row.startsOn && noticeDeadline < row.startsOn) return [];
            return [
              {
                number: row.number,
                customer: row.customer,
                noticeDeadline,
                situation,
              },
            ];
          });
        },
        finance: () => readWaitingFinanceOrders(database),
      },
      now,
    ),
  );
}
