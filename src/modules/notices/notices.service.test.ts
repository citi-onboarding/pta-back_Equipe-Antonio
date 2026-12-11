import { expect, it, vi } from "vitest";

import {
  createNoticesService,
  type ContractNoticeSource,
} from "./notices.service.js";

const asOf = new Date("2026-12-07T13:00:00Z");
const row = (
  number: string,
  code: string,
  situation: ContractNoticeSource["situation"] = "notify_by",
): ContractNoticeSource => ({
  number,
  customer: { code, companyName: "Synthetic company" },
  noticeDeadline: "2026-12-03",
  situation,
});

it("uses the customer list when a code cannot open its own detail", async () => {
  const contracts = ["", ".", "..", "A".repeat(65), "AC%2F10"].map(
    (code, index) => row(String(index), code),
  );
  const finance = vi.fn().mockResolvedValue([]);
  const service = createNoticesService(
    { contracts: () => Promise.resolve(contracts), finance },
    () => asOf,
  );
  const response = await service.list({ role: "SELLER", userId: "seller-a" });
  expect(response.notices.map(({ link }) => link)).toEqual(
    contracts.map(() => "/clientes"),
  );
  expect(finance).not.toHaveBeenCalled();
});

it.fails(
  "S3-45-A1 uses the customer list for either case of an encoded slash",
  async () => {
    const contracts = [row("1", "AC%2F10"), row("2", "AC%2f10")];
    const service = createNoticesService(
      {
        contracts: () => Promise.resolve(contracts),
        finance: () => Promise.resolve([]),
      },
      () => asOf,
    );

    const { notices } = await service.list({
      role: "SELLER",
      userId: "seller-a",
    });

    expect(notices.map(({ link }) => link)).toEqual(["/clientes", "/clientes"]);
  },
);

it("sorts ties by kind and source ID regardless of source order", async () => {
  const contracts = [
    row("B", "B"),
    row("C", "C", "notice_overdue"),
    row("A", "A"),
  ];
  const orders = ["b", "a"].map((id) => ({
    id,
    companyName: "Synthetic Company",
    seller: "Synthetic Seller",
    totalCents: 18_400,
    forwardedAt: new Date("2026-12-03T13:00:00Z"),
  }));
  const service = createNoticesService(
    {
      contracts: () => Promise.resolve(contracts),
      finance: () => Promise.resolve(orders),
    },
    () => asOf,
  );
  const first = await service.list({ role: "MANAGER" });
  expect(first.notices.map(({ kind }) => kind)).toEqual([
    "contract_notice",
    "contract_notice",
    "contract_notice_overdue",
    "order_waiting_finance",
    "order_waiting_finance",
  ]);
  expect(first.notices[0]?.detail).toContain("Contrato A ");
  expect(first.notices[1]?.detail).toContain("Contrato B ");
  expect(first.notices[2]?.detail).toContain("venceu em 03/12/2026");
  expect(first.notices.slice(3).map(({ link }) => link)).toEqual([
    "/pedidos/a",
    "/pedidos/b",
  ]);
  contracts.reverse();
  orders.reverse();
  expect(await service.list({ role: "MANAGER" })).toEqual(first);
});

it("names the customer, the seller and the total of a waiting order", async () => {
  const service = createNoticesService(
    {
      contracts: () => Promise.resolve([]),
      finance: () =>
        Promise.resolve([
          {
            id: "order-1",
            companyName: "Synthetic Company",
            seller: "Synthetic Seller",
            totalCents: 1_840_000,
            forwardedAt: new Date("2026-12-03T13:00:00Z"),
          },
        ]),
    },
    () => asOf,
  );

  const { notices } = await service.list({ role: "FINANCE" });

  expect(notices[0]?.detail).toBe(
    "Pedido de R$ 18.400,00 de Synthetic Company, vendedor Synthetic Seller, aguarda o financeiro desde 03/12/2026.",
  );
});
