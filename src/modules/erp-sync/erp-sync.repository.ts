import type { Database } from "../../shared/database/create-database.js";
import type { Prisma } from "../../shared/database/generated/client.js";
import type {
  SyncOutcome,
  SyncResource,
  SyncRunKind,
  SyncRunResult,
} from "../../shared/database/generated/enums.js";
import type {
  ErpCustomer,
  ErpProduct,
  ErpReceivable,
} from "../../shared/erp/erp-client.js";
import { ERP_RECEIVABLES_START } from "../../shared/erp/erp-receivables-start.js";

const MAX_DATABASE_OPERATION_MS = 5_000;
const MAX_LOCK_WAIT_MS = 1_000;
// Postgres cancels a statement a few milliseconds before the clock reads the deadline.
const DEADLINE_CANCEL_TOLERANCE_MS = 50;

export interface PageCheckpoint {
  updatedSince: Date | null;
  nextPage: number;
  completedSince?: Date | null;
  activeStartedAt?: Date | null;
  scanTotal?: number | null;
}

export interface Lease {
  owner: string;
  at: Date;
}

export class LeaseLostError extends Error {
  override readonly name = "LeaseLostError";

  constructor() {
    super("The ERP synchronization lease is no longer held.");
  }
}

/** A database operation was asked to start after the round deadline. */
export class SyncDeadlineError extends Error {
  override readonly name = "SyncDeadlineError";

  constructor() {
    super("ERP sync database deadline exceeded.");
  }
}

export interface RoundOutcome {
  outcome: SyncOutcome;
  at: Date;
  failureKind?: string;
  cooldownUntil?: Date;
}

export interface RunClose {
  id: number;
  rateLimitWaits: number;
  outageRetries: number;
  failureHttpStatus?: number | undefined;
}

export interface RunPaging {
  page: number;
  pageSize: number;
}

/** The run record column that counts the saved records of each resource. */
const savedColumn = {
  customers: "customersSaved",
  products: "productsSaved",
  receivables: "receivablesSaved",
} as const satisfies Record<SyncResource, string>;

export interface StoredSyncRun {
  id: number;
  kind: SyncRunKind;
  startedAt: Date;
  endedAt: Date | null;
  result: SyncRunResult;
  failureKind: string | null;
  failureHttpStatus: number | null;
  customersSaved: number;
  productsSaved: number;
  receivablesSaved: number;
  rateLimitWaits: number;
  outageRetries: number;
}

export interface StoredSellerChange {
  customerCode: string;
  previousSellerCode: string;
  newSellerCode: string;
  erpChangedAt: Date;
  detectedAt: Date;
}

export interface StoredCustomer {
  erpCode: string;
  creditLimitCents: number;
}

export interface StoredProduct {
  erpCode: string;
  listPriceCents: number;
  active: boolean;
}

export interface StoredReceivable {
  erpNumber: number;
  amountCents: number;
  paidOn: Date | null;
  status: ErpReceivable["status"];
}

function receivableData(receivable: ErpReceivable) {
  return {
    customerCode: receivable.cliente,
    erpOrderNumber: receivable.pedidoErp,
    installment: receivable.parcela,
    amountCents: receivable.valorCentavos,
    issuedOn: new Date(receivable.emissao),
    dueOn: new Date(receivable.vencimento),
    paidOn:
      receivable.pagamento === null ? null : new Date(receivable.pagamento),
    status: receivable.status,
    erpUpdatedAt: new Date(receivable.atualizadoEm),
  };
}

function productData(product: ErpProduct) {
  return {
    description: product.descricao,
    category: product.categoria,
    unit: product.unidade,
    listPriceCents: product.precoTabelaCentavos,
    active: product.ativo,
    erpUpdatedAt: new Date(product.atualizadoEm),
  };
}

function customerData(customer: ErpCustomer) {
  return {
    companyName: customer.razaoSocial,
    cnpj: customer.cnpj,
    city: customer.cidade,
    state: customer.uf,
    segment: customer.segmento,
    creditLimitCents: customer.limiteCreditoCentavos,
    sellerCode: customer.vendedor,
    registeredOn: new Date(customer.dataCadastro),
    status: customer.status,
    erpUpdatedAt: new Date(customer.atualizadoEm),
  };
}

/** PostgreSQL 55P03 (lock_not_available), as Prisma 7 reports it through the pg adapter. */
function isLockTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  return (
    code === "P2010" &&
    meta?.driverAdapterError?.cause?.originalCode === "55P03"
  );
}

/** Why a month of the ERP order count cannot be trusted (S3-19, D-C). */
export type OrderCountProblemReason =
  "erp_order_date_missing" | "erp_order_listing_unordered";

export interface OrderCountState {
  countingStartedAt: Date;
  countedThrough: Date;
  lastNumero: number;
  lastPage: number;
}

export interface OrderCountPage {
  counts: { month: string; orders: number; withPortalReference: number }[];
  problems: { month: string; reason: OrderCountProblemReason }[];
  state: Omit<OrderCountState, "countingStartedAt">;
}

/**
 * Adds to the count of a Recife month. A month flagged as unordered keeps
 * that reason, the stronger of the two (D-C).
 */
async function addMonthCount(
  client: Prisma.TransactionClient,
  month: string,
  at: Date,
  add: {
    orders: number;
    withPortalReference: number;
    reason: OrderCountProblemReason | null;
  },
): Promise<void> {
  const first = `${month}-01`;
  await client.$executeRaw`
    INSERT INTO erp_order_month_counts
      (month, orders, with_portal_reference, reason, updated_at)
    VALUES (${first}::date, ${add.orders}, ${add.withPortalReference},
      ${add.reason}::varchar, ${at})
    ON CONFLICT (month) DO UPDATE SET
      orders = erp_order_month_counts.orders + EXCLUDED.orders,
      with_portal_reference = erp_order_month_counts.with_portal_reference
        + EXCLUDED.with_portal_reference,
      reason = CASE
        WHEN erp_order_month_counts.reason = 'erp_order_listing_unordered'
          THEN erp_order_month_counts.reason
        ELSE COALESCE(EXCLUDED.reason, erp_order_month_counts.reason)
      END,
      updated_at = EXCLUDED.updated_at
  `;
}

export function createErpSyncRepository(
  database: Database,
  now: () => number = Date.now,
) {
  async function bounded<T>(
    deadlineMs: number | undefined,
    work: (client: Prisma.TransactionClient) => Promise<T>,
    transactionLimit: "operation" | "deadline" = "operation",
  ): Promise<T> {
    if (deadlineMs === undefined) return database.$transaction(work);
    const remainingMs = Math.floor(deadlineMs - now());
    if (remainingMs <= 0) {
      throw new SyncDeadlineError();
    }
    const useFullBudget = transactionLimit === "deadline";
    const limitsFor = (leftMs: number) => {
      const operationMs = Math.min(MAX_DATABASE_OPERATION_MS, leftMs);
      const lockWaitMs = Math.max(
        1,
        Math.min(MAX_LOCK_WAIT_MS, Math.floor(operationMs / 2)),
      );
      return { operationMs, lockWaitMs };
    };
    const beforeConnection = limitsFor(remainingMs);
    return database.$transaction(
      async (client) => {
        // The write budget includes any wait to obtain a connection, so its
        // statement limits come from what is left now, not before the wait.
        const leftMs = useFullBudget
          ? Math.floor(deadlineMs - now())
          : remainingMs;
        if (leftMs <= 0) throw new SyncDeadlineError();
        const { operationMs, lockWaitMs } = limitsFor(leftMs);
        await client.$queryRaw`
          SELECT
            set_config('statement_timeout', ${String(operationMs)}, true),
            set_config('lock_timeout', ${String(lockWaitMs)}, true)
        `;
        if (!useFullBudget) return work(client);
        // Each statement has its own limit, so a write of many statements
        // could still pass the deadline. Abandon it at the deadline instead
        // of letting the remaining statements run; the rollback follows.
        let timer: NodeJS.Timeout | undefined;
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new SyncDeadlineError());
          }, leftMs);
        });
        const running = work(client);
        // If the deadline wins the race, the abandoned write fails later
        // ("transaction already closed"); that failure is expected.
        running.catch(() => undefined);
        try {
          const result = await Promise.race([running, expired]);
          if (now() >= deadlineMs) throw new SyncDeadlineError();
          return result;
        } catch (error: unknown) {
          // A statement cut at the deadline is the deadline, not a storage fault.
          throw now() >= deadlineMs - DEADLINE_CANCEL_TOLERANCE_MS
            ? new SyncDeadlineError()
            : error;
        } finally {
          clearTimeout(timer);
        }
      },
      {
        maxWait: beforeConnection.operationMs,
        timeout: useFullBudget ? remainingMs : beforeConnection.operationMs,
      },
    );
  }

  async function assertLease(
    client: Prisma.TransactionClient,
    lease: Lease,
  ): Promise<void> {
    const held = await client.$executeRaw`
      UPDATE erp_sync_lease SET owner = owner
      WHERE id = 1 AND owner = ${lease.owner} AND expires_at > ${lease.at}
    `;
    if (held === 0) throw new LeaseLostError();
  }

  async function savePage(
    resource: SyncResource,
    write: (client: Prisma.TransactionClient) => Promise<void>,
    checkpoint?: PageCheckpoint,
    lease?: Lease,
    deadlineMs?: number,
    run?: { id: number; saved: number },
  ): Promise<void> {
    await bounded(deadlineMs, async (client) => {
      if (lease) await assertLease(client, lease);
      await write(client);
      if (checkpoint) {
        await client.syncState.upsert({
          where: { resource },
          create: { resource, ...checkpoint },
          update: checkpoint,
        });
      }
      if (run && run.saved > 0) {
        await client.syncRun.update({
          where: { id: run.id },
          data: { [savedColumn[resource]]: { increment: run.saved } },
        });
      }
    });
  }

  async function upsertCustomers(
    client: Prisma.TransactionClient,
    customers: readonly ErpCustomer[],
  ) {
    const stored = await client.customer.findMany({
      where: { erpCode: { in: customers.map(({ codigo }) => codigo) } },
      select: { erpCode: true, sellerCode: true },
    });
    const sellerByCode = new Map(
      stored.map(({ erpCode, sellerCode }) => [erpCode, sellerCode]),
    );
    const detectedAt = new Date(now());
    const sellerChanges = [];
    for (const customer of customers) {
      const previousSeller = sellerByCode.get(customer.codigo);
      if (
        previousSeller !== undefined &&
        previousSeller !== customer.vendedor
      ) {
        sellerChanges.push({
          customerCode: customer.codigo,
          previousSellerCode: previousSeller,
          newSellerCode: customer.vendedor,
          erpChangedAt: new Date(customer.atualizadoEm),
          detectedAt,
        });
      }
      const data = customerData(customer);
      await client.customer.upsert({
        where: { erpCode: customer.codigo },
        create: { erpCode: customer.codigo, ...data },
        update: data,
      });
      sellerByCode.set(customer.codigo, customer.vendedor);
    }
    if (sellerChanges.length > 0) {
      // No unique key: replays stay idempotent because a change is only
      // detected against the stored seller, inside this page transaction
      // and under the lease, so A -> B -> A keeps both rows (ADR-0004).
      await client.customerSellerChange.createMany({
        data: sellerChanges,
      });
    }
  }

  async function upsertReceivables(
    client: Prisma.TransactionClient,
    receivables: readonly ErpReceivable[],
  ) {
    for (const receivable of receivables) {
      const data = receivableData(receivable);
      await client.receivable.upsert({
        where: { erpNumber: receivable.numero },
        create: { erpNumber: receivable.numero, ...data },
        update: data,
      });
    }
  }

  return {
    async acquireLease(
      owner: string,
      at: Date,
      until: Date,
      deadlineMs?: number,
    ): Promise<boolean> {
      try {
        const taken = await bounded(
          deadlineMs,
          (client) =>
            client.$queryRaw<{ owner: string }[]>`
            INSERT INTO erp_sync_lease (id, owner, expires_at)
            VALUES (1, ${owner}, ${until})
            ON CONFLICT (id) DO UPDATE
              SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
              WHERE erp_sync_lease.expires_at <= ${at}
            RETURNING owner
          `,
        );
        return taken.length === 1;
      } catch (error) {
        // The running round locks the lease row while it writes a page. A
        // trigger that outwaits the lock wait meets a lease that is held.
        if (isLockTimeout(error)) return false;
        throw error;
      }
    },
    async releaseLease(owner: string, deadlineMs?: number): Promise<void> {
      if (deadlineMs === undefined) {
        await database.erpSyncLease.deleteMany({ where: { owner } });
        return;
      }
      await bounded(deadlineMs, (client) =>
        client.erpSyncLease.deleteMany({ where: { owner } }),
      );
    },
    async findStatus(deadlineMs?: number) {
      if (deadlineMs === undefined) {
        return database.erpSyncStatus.findUnique({ where: { id: 1 } });
      }
      return bounded(deadlineMs, (client) =>
        client.erpSyncStatus.findUnique({ where: { id: 1 } }),
      );
    },
    async findRecentSessionStart(
      after: Date,
      lease: Lease,
      deadlineMs: number,
    ) {
      return bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        return client.syncRun.findFirst({
          where: {
            kind: "erp_sync",
            startedBySession: true,
            startedAt: { gt: after },
          },
          orderBy: { startedAt: "desc" },
          select: { startedAt: true },
        });
      });
    },
    /**
     * Opens the run record of a round that holds the lease. Any sync record
     * still running belongs to a round that no longer holds it, so it is closed
     * as abandoned first.
     */
    async openRun(
      startedAt: Date,
      lease: Lease,
      deadlineMs?: number,
      startedBySession = false,
    ): Promise<number> {
      return bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        await client.syncRun.updateMany({
          where: { kind: "erp_sync", result: "running" },
          data: {
            result: "interrupted",
            failureKind: "abandoned",
            endedAt: new Date(now()),
          },
        });
        const run = await client.syncRun.create({
          data: {
            kind: "erp_sync",
            startedAt,
            startedBySession,
            result: "running",
          },
          select: { id: true },
        });
        return run.id;
      });
    },
    async listRuns({
      page,
      pageSize,
    }: RunPaging): Promise<{ items: StoredSyncRun[]; total: number }> {
      const [items, total] = await database.$transaction(
        [
          database.syncRun.findMany({
            omit: { startedBySession: true },
            orderBy: [{ startedAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          database.syncRun.count(),
        ],
        { isolationLevel: "RepeatableRead" },
      );
      return { items, total };
    },
    async recordOutcome(
      round: RoundOutcome,
      lease?: Lease,
      deadlineMs?: number,
      run?: RunClose,
    ): Promise<void> {
      const data = {
        lastAttemptAt: round.at,
        lastOutcome: round.outcome,
        lastFailureKind: round.failureKind ?? null,
        cooldownUntil: round.cooldownUntil ?? null,
        ...(round.outcome === "completed" ? { lastSucceededAt: round.at } : {}),
      };
      await bounded(deadlineMs, async (client) => {
        if (lease) await assertLease(client, lease);
        await client.erpSyncStatus.upsert({
          where: { id: 1 },
          create: { id: 1, ...data },
          update: data,
        });
        if (run) {
          // Only a record still running is closed: one closed as abandoned
          // by a newer round keeps that result.
          await client.syncRun.updateMany({
            where: { id: run.id, result: "running" },
            data: {
              result: round.outcome,
              endedAt: round.at,
              failureKind: round.failureKind ?? null,
              failureHttpStatus: run.failureHttpStatus ?? null,
              rateLimitWaits: run.rateLimitWaits,
              outageRetries: run.outageRetries,
            },
          });
        }
      });
    },
    /**
     * Records a wait the ERP asked of a customer refresh, so rounds and other
     * refreshes respect it. It only extends a wait, never shortens one, and
     * leaves the round's own fields alone: a refresh is not a round. Without a
     * status row (no round has run yet) nothing is recorded.
     */
    async extendCooldown(
      until: Date,
      lease: Lease,
      deadlineMs?: number,
    ): Promise<void> {
      await bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        await client.$executeRaw`
          UPDATE erp_sync_status
          SET cooldown_until = GREATEST(COALESCE(cooldown_until, ${until}), ${until})
          WHERE id = 1
        `;
      });
    },
    async findOrderCountState(
      deadlineMs?: number,
    ): Promise<OrderCountState | null> {
      const select = {
        countingStartedAt: true,
        countedThrough: true,
        lastNumero: true,
        lastPage: true,
      } as const;
      if (deadlineMs === undefined) {
        return database.erpOrderCountState.findUnique({
          where: { id: 1 },
          select,
        });
      }
      return bounded(deadlineMs, (client) =>
        client.erpOrderCountState.findUnique({ where: { id: 1 }, select }),
      );
    },
    // S3-19 (D-A): the first round only fixes where counting starts.
    async startOrderCount(
      start: { countingStartedAt: Date; lastNumero: number; lastPage: number },
      lease: Lease,
      deadlineMs: number,
    ): Promise<void> {
      await bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        await client.erpOrderCountState.upsert({
          where: { id: 1 },
          create: { id: 1, countedThrough: start.countingStartedAt, ...start },
          update: {},
        });
      });
    },
    // One listing page: its counts and the new position, or neither.
    async saveOrderCountPage(
      page: OrderCountPage,
      lease: Lease,
      deadlineMs: number,
    ): Promise<void> {
      await bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        const at = new Date(now());
        for (const count of page.counts) {
          await addMonthCount(client, count.month, at, {
            orders: count.orders,
            withPortalReference: count.withPortalReference,
            reason: null,
          });
        }
        for (const problem of page.problems) {
          await addMonthCount(client, problem.month, at, {
            orders: 0,
            withPortalReference: 0,
            reason: problem.reason,
          });
        }
        await client.erpOrderCountState.update({
          where: { id: 1 },
          data: page.state,
        });
      });
    },
    // A page that cannot be trusted is not counted; its months are flagged.
    async recordOrderCountProblem(
      problem: { months: string[]; reason: OrderCountProblemReason },
      lease: Lease,
      deadlineMs: number,
    ): Promise<void> {
      await bounded(deadlineMs, async (client) => {
        await assertLease(client, lease);
        const at = new Date(now());
        for (const month of problem.months) {
          await addMonthCount(client, month, at, {
            orders: 0,
            withPortalReference: 0,
            reason: problem.reason,
          });
        }
      });
    },
    async findSyncState(resource: SyncResource, deadlineMs?: number) {
      if (deadlineMs === undefined) {
        return database.syncState.findUnique({ where: { resource } });
      }
      return bounded(deadlineMs, (client) =>
        client.syncState.findUnique({ where: { resource } }),
      );
    },
    async findCheckpoint(
      resource: SyncResource,
    ): Promise<PageCheckpoint | null> {
      return database.syncState.findUnique({
        where: { resource },
        select: { updatedSince: true, nextPage: true },
      });
    },
    // The lease is required: a customer page is written only by the round
    // that holds the turn ("One round at a time").
    async saveCustomers(
      customers: readonly ErpCustomer[],
      checkpoint: PageCheckpoint | undefined,
      lease: Lease,
      deadlineMs?: number,
      runId?: number,
    ): Promise<void> {
      await savePage(
        "customers",
        (client) => upsertCustomers(client, customers),
        checkpoint,
        lease,
        deadlineMs,
        runId === undefined
          ? undefined
          : { id: runId, saved: customers.length },
      );
    },
    async saveCustomerRefresh(
      customer: ErpCustomer,
      titles: readonly ErpReceivable[],
      attemptedAt: Date,
      lease: Lease,
      deadlineMs: number,
    ): Promise<void> {
      await bounded(
        deadlineMs,
        async (client) => {
          await assertLease(client, lease);
          await upsertCustomers(client, [customer]);
          await upsertReceivables(client, titles);
          // The ERP snapshot covers this customer from the same date used in its query.
          await client.receivable.deleteMany({
            where: {
              customerCode: customer.codigo,
              issuedOn: { gte: new Date(`${ERP_RECEIVABLES_START}T00:00:00Z`) },
              erpNumber: { notIn: titles.map(({ numero }) => numero) },
            },
          });
          await client.customerRefresh.update({
            where: { customerCode: customer.codigo },
            data: { refreshedAt: attemptedAt },
          });
        },
        "deadline",
      );
    },
    async findSellerChanges(
      customerCode: string,
    ): Promise<StoredSellerChange[]> {
      return database.customerSellerChange.findMany({
        where: { customerCode },
        select: {
          customerCode: true,
          previousSellerCode: true,
          newSellerCode: true,
          erpChangedAt: true,
          detectedAt: true,
        },
        orderBy: [{ erpChangedAt: "asc" }, { id: "asc" }],
      });
    },
    async findCustomers(): Promise<StoredCustomer[]> {
      return database.customer.findMany({
        select: { erpCode: true, creditLimitCents: true },
        orderBy: { erpCode: "asc" },
      });
    },
    async saveProducts(
      products: readonly ErpProduct[],
      checkpoint?: PageCheckpoint,
      lease?: Lease,
      deadlineMs?: number,
      runId?: number,
    ): Promise<void> {
      await savePage(
        "products",
        async (client) => {
          for (const product of products) {
            const data = productData(product);
            await client.product.upsert({
              where: { erpCode: product.codigo },
              create: { erpCode: product.codigo, ...data },
              update: data,
            });
          }
        },
        checkpoint,
        lease,
        deadlineMs,
        runId === undefined ? undefined : { id: runId, saved: products.length },
      );
    },
    async findProducts(): Promise<StoredProduct[]> {
      return database.product.findMany({
        select: { erpCode: true, listPriceCents: true, active: true },
        orderBy: { erpCode: "asc" },
      });
    },
    async saveReceivables(
      receivables: readonly ErpReceivable[],
      checkpoint?: PageCheckpoint,
      lease?: Lease,
      deadlineMs?: number,
      runId?: number,
    ): Promise<void> {
      await savePage(
        "receivables",
        (client) => upsertReceivables(client, receivables),
        checkpoint,
        lease,
        deadlineMs,
        runId === undefined
          ? undefined
          : { id: runId, saved: receivables.length },
      );
    },
    async findReceivables(): Promise<StoredReceivable[]> {
      return database.receivable.findMany({
        select: {
          erpNumber: true,
          amountCents: true,
          paidOn: true,
          status: true,
        },
        orderBy: { erpNumber: "asc" },
      });
    },
  };
}
