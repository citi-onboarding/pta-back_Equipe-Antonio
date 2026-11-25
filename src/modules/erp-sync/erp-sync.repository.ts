import type { Database } from "../../shared/database/create-database.js";
import type {
  ErpCustomer,
  ErpProduct,
  ErpReceivable,
} from "../../shared/erp/erp-client.js";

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
  return {
    async saveCustomers(customers: readonly ErpCustomer[]): Promise<void> {
      await database.$transaction(
        customers.map((customer) => {
          const data = customerData(customer);
          return database.customer.upsert({
            where: { erpCode: customer.codigo },
            create: { erpCode: customer.codigo, ...data },
            update: data,
          });
        }),
      );
    },
    async findCustomers(): Promise<StoredCustomer[]> {
      return database.customer.findMany({
        select: { erpCode: true, creditLimitCents: true },
        orderBy: { erpCode: "asc" },
      });
    },
    async saveProducts(products: readonly ErpProduct[]): Promise<void> {
      await database.$transaction(
        products.map((product) => {
          const data = productData(product);
          return database.product.upsert({
            where: { erpCode: product.codigo },
            create: { erpCode: product.codigo, ...data },
            update: data,
          });
        }),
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
    ): Promise<void> {
      await database.$transaction(
        receivables.map((receivable) => {
          const data = receivableData(receivable);
          return database.receivable.upsert({
            where: { erpNumber: receivable.numero },
            create: { erpNumber: receivable.numero, ...data },
            update: data,
          });
        }),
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
