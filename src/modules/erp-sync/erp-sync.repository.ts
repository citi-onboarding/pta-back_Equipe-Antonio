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
  async function savePage(
    resource: SyncResource,
    writes: Prisma.PrismaPromise<unknown>[],
    checkpoint?: PageCheckpoint,
  ): Promise<void> {
    if (checkpoint) {
      writes.push(
        database.syncState.upsert({
          where: { resource },
          create: { resource, ...checkpoint },
          update: checkpoint,
        }),
      );
    }
    await database.$transaction(writes);
  }

  return {
    async findStatus() {
      return database.erpSyncStatus.findUnique({ where: { id: 1 } });
    },
    async recordOutcome(round: RoundOutcome): Promise<void> {
      const data = {
        lastAttemptAt: round.at,
        lastOutcome: round.outcome,
        lastFailureKind: round.failureKind ?? null,
        cooldownUntil: round.cooldownUntil ?? null,
        ...(round.outcome === "completed" ? { lastSucceededAt: round.at } : {}),
      };
      await database.erpSyncStatus.upsert({
        where: { id: 1 },
        create: { id: 1, ...data },
        update: data,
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
    ): Promise<void> {
      const writes = customers.map((customer) => {
        const data = customerData(customer);
        return database.customer.upsert({
          where: { erpCode: customer.codigo },
          create: { erpCode: customer.codigo, ...data },
          update: data,
        });
      });
      await savePage("customers", writes, checkpoint);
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
    ): Promise<void> {
      const writes = products.map((product) => {
        const data = productData(product);
        return database.product.upsert({
          where: { erpCode: product.codigo },
          create: { erpCode: product.codigo, ...data },
          update: data,
        });
      });
      await savePage("products", writes, checkpoint);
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
    ): Promise<void> {
      const writes = receivables.map((receivable) => {
        const data = receivableData(receivable);
        return database.receivable.upsert({
          where: { erpNumber: receivable.numero },
          create: { erpNumber: receivable.numero, ...data },
          update: data,
        });
      });
      await savePage("receivables", writes, checkpoint);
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
