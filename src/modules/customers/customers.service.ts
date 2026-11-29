import type {
  CustomerStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { daysBetween, todayInRecife } from "../../shared/time/business-date.js";

export interface CustomerSummary {
  code: string;
  companyName: string;
  cnpj: string;
  city: string;
  state: string;
  seller: string;
  status: CustomerStatus;
}

export type CustomerRow = CustomerSummary & {
  segment: string;
  creditLimitCents: number;
};

export interface UnpaidReceivable {
  number: number;
  amountCents: number;
  dueOn: string;
}

export type OverdueReceivable = UnpaidReceivable & { daysOverdue: number };

export type NewOrderReason =
  "OVERDUE_RECEIVABLES" | "CUSTOMER_BLOCKED" | "CUSTOMER_INACTIVE";

export interface NewOrder {
  allowed: boolean;
  reasons: NewOrderReason[];
}

export interface CustomerCredit {
  openCents: number;
  overdueCents: number;
  availableCents: number;
  overdueReceivables: OverdueReceivable[];
}

export type CustomerRecord = CustomerRow &
  CustomerCredit & { newOrder: NewOrder; asOf: string };

export interface CustomerSession {
  id: string;
  role: Role;
}

export interface CustomersRepository {
  findSellerCode(userId: string): Promise<string | null>;
  listCustomers(portfolio: string | undefined): Promise<CustomerSummary[]>;
  findCustomer(
    code: string,
    portfolio: string | undefined,
  ): Promise<CustomerRow | null>;
  customerExists(code: string): Promise<boolean>;
  listUnpaidReceivables(customerCode: string): Promise<UnpaidReceivable[]>;
}

export function calculateCredit(
  creditLimitCents: number,
  unpaidReceivables: UnpaidReceivable[],
  asOf: string,
): CustomerCredit {
  let openCents = 0;
  let overdueCents = 0;
  const overdueReceivables: OverdueReceivable[] = [];

  for (const receivable of unpaidReceivables) {
    if (receivable.dueOn < asOf) {
      overdueCents += receivable.amountCents;
      overdueReceivables.push({
        ...receivable,
        daysOverdue: daysBetween(receivable.dueOn, asOf),
      });
    } else {
      openCents += receivable.amountCents;
    }
  }

  overdueReceivables.sort(
    (left, right) =>
      left.dueOn.localeCompare(right.dueOn) || left.number - right.number,
  );

  return {
    openCents,
    overdueCents,
    availableCents: creditLimitCents - openCents - overdueCents,
    overdueReceivables,
  };
}

export function decideNewOrder(
  status: CustomerStatus,
  hasOverdueReceivables: boolean,
): NewOrder {
  const reasons: NewOrderReason[] = [];
  if (hasOverdueReceivables) {
    reasons.push("OVERDUE_RECEIVABLES");
  }
  if (status === "BLOQUEADO") {
    reasons.push("CUSTOMER_BLOCKED");
  }
  if (status === "INATIVO") {
    reasons.push("CUSTOMER_INACTIVE");
  }
  return { allowed: reasons.length === 0, reasons };
}

export function createCustomersService(
  repository: CustomersRepository,
  now: () => Date,
) {
  // `portfolio` is the seller code a seller is limited to, or undefined for
  // roles that see every customer. Null means a seller with no portfolio.
  async function resolvePortfolio(
    session: CustomerSession,
  ): Promise<string | undefined | null> {
    if (session.role !== "SELLER") {
      return undefined;
    }
    return repository.findSellerCode(session.id);
  }

  return {
    async search(
      session: CustomerSession,
      _text: string,
    ): Promise<{ customers: CustomerSummary[] }> {
      const portfolio = await resolvePortfolio(session);
      if (portfolio === null) {
        return { customers: [] };
      }
      await repository.listCustomers(portfolio);
      return { customers: [] };
    },

    async getRecord(
      session: CustomerSession,
      code: string,
    ): Promise<CustomerRecord> {
      const portfolio = await resolvePortfolio(session);
      if (portfolio === null) {
        throw forbidden();
      }

      const customer = await repository.findCustomer(code, portfolio);
      if (customer === null) {
        throw (await repository.customerExists(code))
          ? forbidden()
          : new HttpProblem(404, "Not Found", "Customer was not found.");
      }

      const asOf = todayInRecife(now());
      const credit = calculateCredit(
        customer.creditLimitCents,
        await repository.listUnpaidReceivables(code),
        asOf,
      );

      return {
        ...customer,
        ...credit,
        newOrder: decideNewOrder(
          customer.status,
          credit.overdueReceivables.length > 0,
        ),
        asOf,
      };
    },
  };
}

function forbidden(): HttpProblem {
  return new HttpProblem(
    403,
    "Forbidden",
    "You do not have access to this customer.",
  );
}
