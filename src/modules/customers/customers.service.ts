import type {
  CustomerStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import {
  calculateCredit,
  decideNewOrder,
  isOverdue,
} from "../../shared/credit/credit.js";
import type {
  CustomerCredit,
  NewOrder,
  UnpaidReceivable,
} from "../../shared/credit/credit.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { todayInRecife } from "../../shared/time/business-date.js";

export interface CustomerSummary {
  code: string;
  companyName: string;
  cnpj: string;
  city: string;
  state: string;
  seller: string;
  status: CustomerStatus;
}

type CustomerListItem = CustomerSummary & { hasOverdue: boolean };

export interface CustomerTitle extends UnpaidReceivable {
  issuedOn: string;
  paidOn: string | null;
}

interface CustomerDetails extends CustomerSummary {
  segment: string;
}

interface FullAccess {
  access: "FULL";
  creditLimitCents: number;
}

interface FormerSellerAccess {
  access: "FORMER_SELLER";
  creditLimitCents: null;
}

export type CustomerRow = CustomerDetails & (FullAccess | FormerSellerAccess);

type RecordCredit = CustomerCredit & { newOrder: NewOrder };

export type CustomerRecord = CustomerDetails & {
  asOf: string;
  /** When the stored data was last read from the ERP, if known. */
  dataAsOf: string | null;
  titles: CustomerTitle[];
} & (
    | (FullAccess & RecordCredit)
    | (FormerSellerAccess & { [Key in keyof RecordCredit]: null })
  );
export interface CustomerSession {
  id: string;
  role: Role;
}

export interface CustomerReads {
  findSellerCode(userId: string): Promise<string | null>;
  listCustomers(portfolio: string | undefined): Promise<CustomerSummary[]>;
  listRecentCustomers(
    portfolio: string | undefined,
  ): Promise<CustomerSummary[]>;
  listUnpaidDueDates(
    customerCodes: string[],
    portfolio: string | undefined,
  ): Promise<{ customerCode: string; dueOn: string }[]>;
  findCustomer(
    code: string,
    portfolio: string | undefined,
  ): Promise<CustomerRow | null>;
  customerExists(code: string): Promise<boolean>;
  listTitles(
    customerCode: string,
    portfolio: string | undefined,
  ): Promise<CustomerTitle[]>;
  listUnpaidReceivables(
    customerCode: string,
    portfolio?: string,
  ): Promise<UnpaidReceivable[]>;
  findDataAsOf(customerCode: string): Promise<Date | null>;
}

export interface CustomersRepository extends CustomerReads {
  withRecordSnapshot<T>(
    read: (snapshot: CustomerReads) => Promise<T>,
  ): Promise<T>;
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
    reads: CustomerReads,
  ): Promise<CustomerScope> {
    if (session.role !== "SELLER") {
      return { kind: "everyone" };
    }
    const sellerCode = await reads.findSellerCode(session.id);
    return sellerCode === null
      ? { kind: "nothing" }
      : { kind: "portfolio", sellerCode };
  }

  async function summarizeList(
    customers: CustomerSummary[],
    reads: CustomerReads,
    portfolio: string | undefined,
  ): Promise<{ customers: CustomerListItem[] }> {
    if (customers.length === 0) return { customers: [] };

    const asOf = todayInRecife(now());
    const dueDates = await reads.listUnpaidDueDates(
      customers.map(({ code }) => code),
      portfolio,
    );
    const overdueCodes = new Set(
      dueDates
        .filter(({ dueOn }) => isOverdue(dueOn, asOf))
        .map(({ customerCode }) => customerCode),
    );
    return {
      customers: customers.map((customer) => ({
        ...toSummary(customer),
        hasOverdue: overdueCodes.has(customer.code),
      })),
    };
  }

  function readCustomerList(
    session: CustomerSession,
    select: (
      snapshot: CustomerReads,
      portfolio: string | undefined,
    ) => Promise<CustomerSummary[]>,
  ): Promise<{ customers: CustomerListItem[] }> {
    return repository.withRecordSnapshot(async (snapshot) => {
      const scope = await resolveScope(session, snapshot);
      if (scope.kind === "nothing") return { customers: [] };

      const portfolio = portfolioOf(scope);
      const customers = await select(snapshot, portfolio);
      return summarizeList(customers, snapshot, portfolio);
    });
  }

  return {
    search(session: CustomerSession, text: string) {
      return readCustomerList(session, async (snapshot, portfolio) => {
        const matches = createMatcher(text);
        const candidates = await snapshot.listCustomers(portfolio);
        return sortByNameThenCode(candidates.filter(matches)).slice(
          0,
          maxSearchResults,
        );
      });
    },

    recent(session: CustomerSession) {
      return readCustomerList(session, (snapshot, portfolio) =>
        snapshot.listRecentCustomers(portfolio),
      );
    },

    async getRecord(
      session: CustomerSession,
      code: string,
    ): Promise<CustomerRecord> {
      return repository.withRecordSnapshot(async (snapshot) => {
        const scope = await resolveScope(session, snapshot);
        if (scope.kind === "nothing") {
          throw forbidden();
        }

        const portfolio = portfolioOf(scope);
        const customer = await snapshot.findCustomer(code, portfolio);
        // RN-08: a customer outside the portfolio looks like one that does
        // not exist, so the codes that exist cannot be discovered.
        if (customer === null) {
          throw notFound();
        }

        const asOf = todayInRecife(now());
        const titles = await snapshot.listTitles(code, portfolio);
        const dataAsOf =
          (await snapshot.findDataAsOf(code))?.toISOString() ?? null;
        if (customer.access === "FORMER_SELLER") {
          return {
            ...customer,
            asOf,
            dataAsOf,
            titles,
            openCents: null,
            overdueCents: null,
            availableCents: null,
            overdueReceivables: null,
            newOrder: null,
          };
        }
        const credit = calculateCredit(
          customer.creditLimitCents,
          await snapshot.listUnpaidReceivables(code, portfolio),
          asOf,
        );

        return {
          ...customer,
          ...credit,
          titles,
          newOrder: decideNewOrder(
            customer.status,
            credit.overdueReceivables.length > 0,
          ),
          asOf,
          dataAsOf,
        };
      });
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
