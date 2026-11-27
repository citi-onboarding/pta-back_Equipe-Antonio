import type { Database } from "../../shared/database/create-database.js";
import type { Prisma } from "../../shared/database/generated/client.js";
import type {
  SyncOutcome,
  SyncResource,
} from "../../shared/database/generated/enums.js";
import type {
  ErpCustomer,
  ErpProduct,
  ErpReceivable,
} from "../../shared/erp/erp-client.js";

const MAX_DATABASE_OPERATION_MS = 5_000;
const MAX_LOCK_WAIT_MS = 1_000;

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

export function createErpSyncRepository(
  database: Database,
  now: () => number = Date.now,
) {
  async function bounded<T>(
    deadlineMs: number | undefined,
    work: (client: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (deadlineMs === undefined) return database.$transaction(work);
    const remainingMs = Math.floor(deadlineMs - now());
    if (remainingMs <= 0) {
      throw new SyncDeadlineError();
    }
    const operationMs = Math.min(MAX_DATABASE_OPERATION_MS, remainingMs);
    const lockWaitMs = Math.max(
      1,
      Math.min(MAX_LOCK_WAIT_MS, Math.floor(operationMs / 2)),
    );
    return database.$transaction(
      async (client) => {
        await client.$queryRaw`
          SELECT
            set_config('statement_timeout', ${String(operationMs)}, true),
            set_config('lock_timeout', ${String(lockWaitMs)}, true)
        `;
        return work(client);
      },
      { maxWait: operationMs, timeout: operationMs },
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
    });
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
    async recordOutcome(
      round: RoundOutcome,
      lease?: Lease,
      deadlineMs?: number,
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
    async saveCustomers(
      customers: readonly ErpCustomer[],
      checkpoint?: PageCheckpoint,
      lease?: Lease,
      deadlineMs?: number,
    ): Promise<void> {
      await savePage(
        "customers",
        async (client) => {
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
        },
        checkpoint,
        lease,
        deadlineMs,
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
    ): Promise<void> {
      await savePage(
        "receivables",
        async (client) => {
          for (const receivable of receivables) {
            const data = receivableData(receivable);
            await client.receivable.upsert({
              where: { erpNumber: receivable.numero },
              create: { erpNumber: receivable.numero, ...data },
              update: data,
            });
          }
        },
        checkpoint,
        lease,
        deadlineMs,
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
