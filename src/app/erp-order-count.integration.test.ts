import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createErpSyncRepository } from "../modules/erp-sync/erp-sync.repository.js";
import { createErpSyncService } from "../modules/erp-sync/erp-sync.service.js";
import { createMonitoringMetricsRepository } from "../modules/monitoring-metrics/monitoring-metrics.repository.js";
import { createMonitoringMetricsService } from "../modules/monitoring-metrics/monitoring-metrics.service.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createErpClient } from "../shared/erp/erp-client.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

interface ListedOrder {
  numero: number;
  referenciaPortal: string | null;
  criadoEm: string;
}

const erpOrders: ListedOrder[] = [];

function erpTransport(): typeof fetch {
  return (input) => {
    const url = new URL(new Request(input).url);
    if (url.pathname !== "/v1/pedidos")
      return Promise.resolve(
        Response.json({
          dados: [],
          pagina: 1,
          tamanho: 1,
          total: 0,
          totalPaginas: 0,
        }),
      );
    const requested = Number(url.searchParams.get("pagina"));
    return Promise.resolve(
      Response.json({
        dados: erpOrders.slice((requested - 1) * 50, requested * 50),
        pagina: requested,
        tamanho: 50,
        total: erpOrders.length,
        totalPaginas: Math.ceil(erpOrders.length / 50),
      }),
    );
  };
}

async function syncRound(at: string, maxDurationMs = 290_000) {
  const now = () => Date.parse(at);
  const repository = createErpSyncRepository(connected(), now);
  const client = createErpClient({
    baseUrl: "https://erp.example.test",
    apiKey: "synthetic-key",
    now,
    fetch: erpTransport(),
    wait: () => Promise.resolve(),
  });
  return createErpSyncService({
    client,
    repository,
    now,
    maxDurationMs,
    overlapMs: 1_000,
    pageSize: 1,
    orderCount: { client, store: repository },
  }).run();
}

function metrics(at: string) {
  return createMonitoringMetricsService({
    repository: createMonitoringMetricsRepository(connected()),
    erpOrderWrites: "on",
    now: () => Date.parse(at),
  }).metrics({ from: "2026-10", to: "2026-12" });
}

function addOrders(count: number, criadoEm: string) {
  const last = erpOrders.at(-1)?.numero ?? 0;
  for (let index = 1; index <= count; index += 1)
    erpOrders.push({ numero: last + index, referenciaPortal: null, criadoEm });
}

describe("ERP order count and the share of the ERP orders", () => {
  it("never declares a month complete before the count passes its end (T11)", async () => {
    // Two portal orders accepted by the ERP in December, and one in October.
    const user = await connected().user.create({
      data: {
        email: "seller@example.com",
        passwordHash: "not-used-by-these-tests",
        role: "SELLER",
        sellerCode: "Synthetic Seller",
      },
    });
    await connected().customer.create({
      data: {
        erpCode: "C0001",
        companyName: "Synthetic C0001",
        cnpj: "00000000000191",
        city: "Recife",
        state: "PE",
        segment: "Construtora",
        creditLimitCents: 5_000_000,
        sellerCode: "Synthetic Seller",
        registeredOn: new Date("2025-01-01T00:00:00Z"),
        status: "ATIVO",
        erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
      },
    });
    for (const sentAt of [
      "2026-10-05T12:00:00Z",
      "2026-12-05T12:00:00Z",
      "2026-12-06T12:00:00Z",
    ]) {
      const created = await connected().order.create({
        data: {
          customerCode: "C0001",
          createdByUserId: user.id,
          sellerCode: "Synthetic Seller",
          status: "SENT",
          createdAt: new Date(sentAt),
        },
      });
      await connected().orderStatusChange.create({
        data: {
          orderId: created.id,
          fromStatus: "SENDING",
          toStatus: "SENT",
          changedByUserId: user.id,
          changedAt: new Date(sentAt),
        },
      });
    }

    // Counting starts on 2026-11-15: nothing is counted before it.
    await syncRound("2026-11-15T12:00:00Z");
    addOrders(3, "2026-11-20T12:00:00Z");
    addOrders(4, "2026-12-10T12:00:00Z");
    // 2026-12-31 23:00 in Recife: December has not ended in the count.
    await syncRound("2027-01-01T02:00:00Z");
    const beforeEnd = await metrics("2027-01-01T02:30:00Z");
    const [october, november, december] = beforeEnd.months;
    expect(october?.portalShare).toMatchObject({
      erpOrders: null,
      erpCoverage: "unavailable",
      reason: "erp_count_not_started",
    });
    expect(november?.portalShare).toMatchObject({
      erpOrders: 3,
      erpCoverage: "partial",
      reason: "erp_count_partial",
    });
    expect(december?.portalShare).toMatchObject({
      portalOrders: 2,
      erpOrders: 4,
      erpCoverage: "partial",
      shareBasisPoints: null,
      reason: "erp_count_partial",
    });
    expect(beforeEnd.erpCountedThrough).toBe("2027-01-01T02:00:00.000Z");

    // A step skipped for two days leaves the position behind: still partial.
    await syncRound("2027-01-03T12:00:00Z", 5_000);
    const skipped = await metrics("2027-01-03T12:30:00Z");
    expect(skipped.months[2]?.portalShare).toMatchObject({
      erpCoverage: "partial",
      shareBasisPoints: null,
    });
    expect(skipped.erpCountedThrough).toBe("2027-01-01T02:00:00.000Z");

    // An order created on 2027-01-01 in Recife is counted: December is over.
    addOrders(1, "2027-01-01T03:10:00Z");
    await syncRound("2027-01-03T13:00:00Z");
    const complete = await metrics("2027-01-03T13:30:00Z");
    expect(complete.months[2]?.portalShare).toEqual({
      portalOrders: 2,
      erpOrders: 4,
      erpOrdersWithPortalReference: 0,
      shareBasisPoints: 5000,
      erpCoverage: "complete",
      reason: null,
    });
    // November, where counting started in the middle, stays partial.
    expect(complete.months[1]?.portalShare).toMatchObject({
      erpCoverage: "partial",
      reason: "erp_count_partial",
    });
  });
});
