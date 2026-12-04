import { calculateCredit, decideNewOrder } from "../../shared/credit/credit.js";
import type { UnpaidReceivable } from "../../shared/credit/credit.js";
import type {
  CustomerStatus,
  OrderStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { todayInRecife } from "../../shared/time/business-date.js";

export interface OrderCustomer {
  code: string;
  companyName: string;
  sellerCode: string;
  status: CustomerStatus;
  creditLimitCents: number;
}

export interface OrderItemView {
  productCode: string;
  description: string;
  unit: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  needsReview: boolean;
}

type OrderItemToView = Omit<OrderItemView, "subtotalCents">;

/** The customer as an order shows it. */
export interface OrderCustomerRef {
  code: string;
  companyName: string;
}

export interface OrderView {
  id: string;
  status: OrderStatus;
  customer: OrderCustomerRef;
  items: OrderItemView[];
  totalCents: number;
  credit: { availableCents: number; exceedsCents: number };
}

export interface StoredOrder {
  id: string;
  status: OrderStatus;
  customerCode: string;
  createdByUserId: string;
  totalCents: number;
  items: OrderItemToView[];
}

// What a seller may read: the own creations and the orders of the customers in
// the portfolio today. `null` means every order.
export type ReadScope = { userId: string; sellerCode: string } | null;

export interface OrderFilters {
  customer?: string | undefined;
  status?: OrderStatus | undefined;
  seller?: string | undefined;
}

export interface OrderListRequest {
  scope: ReadScope;
  filters: OrderFilters;
  page: number;
  pageSize: number;
}

export interface OrderSummary {
  id: string;
  customer: OrderCustomerRef;
  seller: string;
  createdAt: Date;
  totalCents: number;
  status: OrderStatus;
  erpOrderNumber: number | null;
}

export interface StoredStatusChange {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedBy: { role: Role; sellerCode: string | null };
  changedAt: Date;
  note: string | null;
}

/** An order as the reader may see it, with the customer as it is today. */
export interface StoredOrderDetail {
  id: string;
  status: OrderStatus;
  totalCents: number;
  items: OrderItemToView[];
  customer: Pick<
    OrderCustomer,
    "code" | "companyName" | "sellerCode" | "creditLimitCents"
  >;
  history: StoredStatusChange[];
}

export interface OrderDetailView extends Omit<OrderView, "credit"> {
  credit: OrderView["credit"] | null;
  history: {
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    changedBy: { name: string | null; role: Role };
    changedAt: string;
    note: string | null;
  }[];
}

export interface ProductForOrder {
  code: string;
  description: string;
  unit: string;
  listPriceCents: number;
  active: boolean;
}

export interface ItemToStore {
  productCode: string;
  quantity: number;
  unitPriceCents: number;
  needsReview: boolean;
}

export interface ItemsReplacement {
  orderId: string;
  items: ItemToStore[];
  totalCents: number;
  changedAt: Date;
}

export interface OrderSession {
  id: string;
  role: Role;
}

export interface NewDraft {
  customerCode: string;
  createdByUserId: string;
  sellerCode: string;
  createdAt: Date;
}

export interface OrdersRepository {
  findSellerCode(userId: string): Promise<string | null>;
  findCustomer(code: string, portfolio: string): Promise<OrderCustomer | null>;
  customerExists(code: string): Promise<boolean>;
  listUnpaidReceivables(customerCode: string): Promise<UnpaidReceivable[]>;
  createDraft(draft: NewDraft): Promise<{ id: string }>;
  findOrder(id: string): Promise<StoredOrder | null>;
  findVisibleOrder(
    id: string,
    scope: ReadScope,
  ): Promise<StoredOrderDetail | null>;
  findProducts(codes: string[]): Promise<ProductForOrder[]>;
  replaceItems(replacement: ItemsReplacement): Promise<boolean>;
  listOrders(
    request: OrderListRequest,
  ): Promise<{ orders: OrderSummary[]; count: number }>;
}

const maxQuantity = 9999;
const maxLines = 50;
const pageSize = 20;
// Postgres INTEGER, the type of total_cents.
const maxTotalCents = 2_147_483_647;
// Metre units: the portal never converts them, it only flags the line.
const metreUnits = new Set(["M", "MT"]);

// The 409 types tell the two conflicts apart for the web, which reads the type
// and not the reasons.
const notEligibleType =
  "https://node-boilerplate.dev/problems/customer-not-eligible";
const notDraftType = "https://node-boilerplate.dev/problems/order-not-draft";
// The 422 about products names every product code that caused it.
const productNotAvailableType =
  "https://node-boilerplate.dev/problems/product-not-available";
const quantityTooLargeType =
  "https://node-boilerplate.dev/problems/quantity-too-large";

export function createOrdersService(
  repository: OrdersRepository,
  now: () => Date,
) {
  // A seller needs a seller code. It is read on every call, never taken from
  // the session.
  async function sellerCodeOf(session: OrderSession): Promise<string> {
    if (session.role !== "SELLER") {
      throw forbidden();
    }
    const sellerCode = await repository.findSellerCode(session.id);
    if (sellerCode === null || sellerCode.trim() === "") {
      throw forbidden();
    }
    return sellerCode;
  }

  // Reading is wider than writing: MANAGER and FINANCE see every order.
  async function readScopeOf(session: OrderSession): Promise<ReadScope> {
    if (session.role === "MANAGER" || session.role === "FINANCE") {
      return null;
    }
    return { userId: session.id, sellerCode: await sellerCodeOf(session) };
  }

  // To change an order it must belong to this seller and to a customer that
  // is still in the seller's current portfolio.
  async function loadOwnOrder(session: OrderSession, id: string) {
    const sellerCode = await sellerCodeOf(session);

    const order = await repository.findOrder(id);
    if (order === null) {
      throw orderNotFound();
    }
    if (order.createdByUserId !== session.id) {
      throw forbidden();
    }

    const customer = await repository.findCustomer(
      order.customerCode,
      sellerCode,
    );
    if (customer === null) {
      throw forbidden();
    }
    return { order, customer };
  }

  async function creditOf(
    customer: Pick<OrderCustomer, "code" | "creditLimitCents">,
    at: Date,
  ) {
    return calculateCredit(
      customer.creditLimitCents,
      await repository.listUnpaidReceivables(customer.code),
      todayInRecife(at),
    );
  }

  return {
    async listOrders(
      session: OrderSession,
      { page, ...filters }: OrderFilters & { page: number },
    ) {
      const scope = await readScopeOf(session);
      const { orders, count } = await repository.listOrders({
        scope,
        filters,
        page,
        pageSize,
      });
      return {
        orders: orders.map((order) => ({
          ...order,
          createdAt: order.createdAt.toISOString(),
        })),
        page,
        totalPages: Math.ceil(count / pageSize),
      };
    },

    async createDraft(
      session: OrderSession,
      customerCode: string,
    ): Promise<OrderView> {
      const sellerCode = await sellerCodeOf(session);

      const customer = await repository.findCustomer(customerCode, sellerCode);
      if (customer === null) {
        if (await repository.customerExists(customerCode)) {
          throw forbidden();
        }
        throw notFound();
      }

      const createdAt = now();
      const credit = await creditOf(customer, createdAt);
      assertEligible(customer, credit.overdueReceivables.length > 0);

      const { id } = await repository.createDraft({
        customerCode: customer.code,
        createdByUserId: session.id,
        sellerCode: customer.sellerCode,
        createdAt,
      });

      return toView(
        { id, status: "DRAFT", totalCents: 0, items: [] },
        customer,
        credit.availableCents,
      );
    },

    // Reading never checks eligibility: a draft stays readable after its
    // customer became overdue or blocked.
    async getOrder(
      session: OrderSession,
      id: string,
    ): Promise<OrderDetailView> {
      const scope = await readScopeOf(session);
      const order = await repository.findVisibleOrder(id, scope);
      if (order === null) {
        throw orderNotFound();
      }
      // A seller who sees an order only as its creator gets no credit figure of
      // a customer of another portfolio, and its receivables are not read.
      const { customer } = order;
      const showsCredit =
        scope === null || customer.sellerCode === scope.sellerCode;
      const credit = showsCredit
        ? creditPosition(
            (await creditOf(customer, now())).availableCents,
            order.totalCents,
          )
        : null;
      return {
        ...orderBody(order, customer),
        credit,
        history: order.history.map(toHistoryEntry),
      };
    },

    async replaceItems(
      session: OrderSession,
      id: string,
      requested: { productCode: string; quantity: number }[],
    ): Promise<OrderView> {
      const { order, customer } = await loadOwnOrder(session, id);
      if (order.status !== "DRAFT") {
        throw notDraft();
      }

      // The customer is checked again, as when the draft was created.
      const changedAt = now();
      const credit = await creditOf(customer, changedAt);
      assertEligible(customer, credit.overdueReceivables.length > 0);

      const quantities = sumQuantities(requested);
      const codes = [...quantities.keys()].sort(compareText);
      const found =
        codes.length === 0 ? [] : await repository.findProducts(codes);
      const { items, totalCents } = priceItems(codes, quantities, found);

      const saved = await repository.replaceItems({
        orderId: order.id,
        items: items.map((item) => ({
          productCode: item.productCode,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents,
          needsReview: item.needsReview,
        })),
        totalCents,
        changedAt,
      });
      // The order can leave DRAFT between the read and the write.
      if (!saved) {
        throw notDraft();
      }

      return toView(
        { id: order.id, status: order.status, totalCents, items },
        customer,
        credit.availableCents,
      );
    },
  };
}

// One line per product: repeated products are summed, then the limits apply.
function sumQuantities(
  requested: { productCode: string; quantity: number }[],
): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const { productCode, quantity } of requested) {
    quantities.set(productCode, (quantities.get(productCode) ?? 0) + quantity);
  }
  if (quantities.size > maxLines) {
    throw unprocessable(`An order has at most ${String(maxLines)} lines.`);
  }
  const tooLarge = [...quantities]
    .filter(([, quantity]) => quantity > maxQuantity)
    .map(([productCode]) => productCode)
    .sort(compareText);
  if (tooLarge.length > 0) {
    throw unprocessable(
      `A product quantity is at most ${String(maxQuantity)}.`,
      quantityTooLargeType,
      tooLarge,
    );
  }
  return quantities;
}

// The price is always the table price read by the server (RN-05). Every
// product is checked before the total is summed, so a refused product is
// reported even after a line that alone would overflow the total.
function priceItems(
  codes: string[],
  quantities: Map<string, number>,
  found: ProductForOrder[],
): { items: OrderItemToView[]; totalCents: number } {
  const products = new Map(found.map((product) => [product.code, product]));
  const available: ProductForOrder[] = [];
  const refused: string[] = [];
  for (const code of codes) {
    const product = products.get(code);
    if (product?.active) {
      available.push(product);
    } else {
      refused.push(code);
    }
  }
  if (refused.length > 0) {
    throw unprocessable(
      "Every product must exist and be active.",
      productNotAvailableType,
      refused,
    );
  }

  let totalCents = 0;
  const items = available.map((product) => {
    const quantity = quantities.get(product.code) ?? 0;
    totalCents += quantity * product.listPriceCents;
    if (totalCents > maxTotalCents) {
      throw unprocessable("The order total is too large.");
    }
    return {
      productCode: product.code,
      description: product.description,
      unit: product.unit,
      quantity,
      unitPriceCents: product.listPriceCents,
      needsReview: metreUnits.has(product.unit.trim().toUpperCase()),
    };
  });
  return { items, totalCents };
}

type OrderToView = Pick<StoredOrder, "id" | "status" | "totalCents" | "items">;

function toView(
  order: OrderToView,
  customer: OrderCustomer,
  availableCents: number,
): OrderView {
  return {
    ...orderBody(order, customer),
    credit: creditPosition(availableCents, order.totalCents),
  };
}

function orderBody(order: OrderToView, customer: OrderCustomerRef) {
  return {
    id: order.id,
    status: order.status,
    customer: { code: customer.code, companyName: customer.companyName },
    items: [...order.items]
      .sort((left, right) => compareText(left.productCode, right.productCode))
      .map((item) => ({
        ...item,
        subtotalCents: item.quantity * item.unitPriceCents,
      })),
    totalCents: order.totalCents,
  };
}

// The name of who changed the status is the seller code, which only sellers
// have. The e-mail never gets here.
function toHistoryEntry({
  changedBy,
  changedAt,
  ...change
}: StoredStatusChange) {
  return {
    ...change,
    changedBy: { name: changedBy.sellerCode, role: changedBy.role },
    changedAt: changedAt.toISOString(),
  };
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

// exceedsCents is never negative; nothing is blocked by it in this module.
function creditPosition(availableCents: number, totalCents: number) {
  return {
    availableCents,
    exceedsCents: Math.max(0, totalCents - availableCents),
  };
}

function assertEligible(
  customer: OrderCustomer,
  hasOverdueReceivables: boolean,
): void {
  const decision = decideNewOrder(customer.status, hasOverdueReceivables);
  if (!decision.allowed) {
    throw new HttpProblem(
      409,
      "Conflict",
      "The customer cannot get a new order.",
      notEligibleType,
      { reasons: decision.reasons },
    );
  }
}

function notDraft(): HttpProblem {
  return new HttpProblem(
    409,
    "Conflict",
    "Only an order in DRAFT can change.",
    notDraftType,
  );
}

function unprocessable(
  detail: string,
  type?: string,
  productCodes?: string[],
): HttpProblem {
  return new HttpProblem(
    422,
    "Unprocessable Entity",
    detail,
    type,
    productCodes === undefined ? {} : { productCodes },
  );
}

function forbidden(): HttpProblem {
  return new HttpProblem(
    403,
    "Forbidden",
    "You do not have access to this customer.",
  );
}

function orderNotFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Order was not found.");
}

function notFound(): HttpProblem {
  return new HttpProblem(404, "Not Found", "Customer was not found.");
}
