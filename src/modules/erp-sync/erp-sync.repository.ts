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

export interface RoundOutcome {
  outcome: SyncOutcome;
  at: Date;
  failureKind?: string;
  cooldownUntil?: Date;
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

export function createErpSyncRepository(database: Database) {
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
  ): Promise<void> {
    await database.$transaction(async (client) => {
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
    async acquireLease(owner: string, at: Date, until: Date): Promise<boolean> {
      const taken = await database.$queryRaw<{ owner: string }[]>`
        INSERT INTO erp_sync_lease (id, owner, expires_at)
        VALUES (1, ${owner}, ${until})
        ON CONFLICT (id) DO UPDATE
          SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
          WHERE erp_sync_lease.expires_at <= ${at}
        RETURNING owner
      `;
      return taken.length === 1;
    },
    async releaseLease(owner: string): Promise<void> {
      await database.erpSyncLease.deleteMany({ where: { owner } });
    },
    async findStatus() {
      return database.erpSyncStatus.findUnique({ where: { id: 1 } });
    },
    async recordOutcome(round: RoundOutcome, lease?: Lease): Promise<void> {
      const data = {
        lastAttemptAt: round.at,
        lastOutcome: round.outcome,
        lastFailureKind: round.failureKind ?? null,
        cooldownUntil: round.cooldownUntil ?? null,
        ...(round.outcome === "completed" ? { lastSucceededAt: round.at } : {}),
      };
      await database.$transaction(async (client) => {
        if (lease) await assertLease(client, lease);
        await client.erpSyncStatus.upsert({
          where: { id: 1 },
          create: { id: 1, ...data },
          update: data,
        });
      });
    },
    async findSyncState(resource: SyncResource) {
      return database.syncState.findUnique({ where: { resource } });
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
    ): Promise<void> {
      await savePage(
        "customers",
        async (client) => {
          for (const customer of customers) {
            const data = customerData(customer);
            await client.customer.upsert({
              where: { erpCode: customer.codigo },
              create: { erpCode: customer.codigo, ...data },
              update: data,
            });
          }
        },
        checkpoint,
        lease,
      );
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
