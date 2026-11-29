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

export interface CustomerRow extends CustomerSummary {
  segment: string;
  creditLimitCents: number;
}

export interface UnpaidReceivable {
  number: number;
  amountCents: number;
  dueOn: string;
}

export interface OverdueReceivable extends UnpaidReceivable {
  daysOverdue: number;
}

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

export interface CustomerRecord extends CustomerRow, CustomerCredit {
  newOrder: NewOrder;
  asOf: string;
}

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

const maxSearchResults = 20;

// Lower-case and drop accents, so "Elétrica" and "ELETRICA" compare equal.
function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function onlyDigits(text: string): string {
  return text.replace(/\D/g, "");
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

// The CNPJ is compared only when the typed text looks like a CNPJ: digits and
// CNPJ punctuation with at least one digit. A code such as C0001 must not
// match every head-office CNPJ that contains 0001.
function createMatcher(text: string): (customer: CustomerSummary) => boolean {
  const needle = normalizeText(text);
  const digits = onlyDigits(text);
  const comparesCnpj = /^[\d./ -]+$/.test(text) && digits.length > 0;

  return (customer) =>
    normalizeText(customer.companyName).includes(needle) ||
    normalizeText(customer.code).includes(needle) ||
    (comparesCnpj && onlyDigits(customer.cnpj).includes(digits));
}

function sortByNameThenCode(customers: CustomerSummary[]): CustomerSummary[] {
  return customers
    .map((customer) => ({
      customer,
      sortName: normalizeText(customer.companyName),
    }))
    .sort(
      (left, right) =>
        compareText(left.sortName, right.sortName) ||
        compareText(left.customer.code, right.customer.code),
    )
    .map(({ customer }) => customer);
}

// Pick the documented fields so nothing else a repository returns can leak.
function toSummary(customer: CustomerSummary): CustomerSummary {
  return {
    code: customer.code,
    companyName: customer.companyName,
    cnpj: customer.cnpj,
    city: customer.city,
    state: customer.state,
    seller: customer.seller,
    status: customer.status,
  };
}

// Who the caller may see: every customer, only the customers of one seller
// code, or nothing (a seller without a seller code).
type CustomerScope =
  | { kind: "everyone" }
  | { kind: "portfolio"; sellerCode: string }
  | { kind: "nothing" };

export function createCustomersService(
  repository: CustomersRepository,
  now: () => Date,
) {
  async function resolveScope(
    session: CustomerSession,
  ): Promise<CustomerScope> {
    if (session.role !== "SELLER") {
      return { kind: "everyone" };
    }
    const sellerCode = await repository.findSellerCode(session.id);
    return sellerCode === null
      ? { kind: "nothing" }
      : { kind: "portfolio", sellerCode };
  }

  return {
    async search(
      session: CustomerSession,
      text: string,
    ): Promise<{ customers: CustomerSummary[] }> {
      const scope = await resolveScope(session);
      if (scope.kind === "nothing") {
        return { customers: [] };
      }

      const matches = createMatcher(text);
      const candidates = await repository.listCustomers(portfolioOf(scope));

      return {
        customers: sortByNameThenCode(candidates.filter(matches))
          .slice(0, maxSearchResults)
          .map(toSummary),
      };
    },

    async getRecord(
      session: CustomerSession,
      code: string,
    ): Promise<CustomerRecord> {
      const scope = await resolveScope(session);
      if (scope.kind === "nothing") {
        throw forbidden();
      }

      const customer = await repository.findCustomer(code, portfolioOf(scope));
      if (customer === null) {
        if (await repository.customerExists(code)) {
          throw forbidden();
        }
        throw notFound();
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

function portfolioOf(
  scope: Exclude<CustomerScope, { kind: "nothing" }>,
): string | undefined {
  return scope.kind === "portfolio" ? scope.sellerCode : undefined;
}

function forbidden(): HttpProblem {
  return new HttpProblem(
    403,
    "Forbidden",
    "You do not have access to this customer.",
  );
}

function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Customer was not found.");
}
