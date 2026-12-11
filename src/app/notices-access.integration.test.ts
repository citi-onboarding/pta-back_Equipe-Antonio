import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createTestSession } from "../../tests/support/test-sessions.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import { createApp } from "./create-app.js";

let postgres: TestPostgres | undefined;
let db: Database;
let app: ReturnType<typeof createApp>;

const tokens = new Map<string, string>();
const decemberMonday = new Date("2026-12-07T13:00:00Z");
const date = (day: string) => new Date(`${day}T00:00:00Z`);

async function signIn(
  name: string,
  role: Role,
  sellerCode: string | null = null,
) {
  const user = await db.user.create({
    data: {
      email: `${name}@example.test`,
      passwordHash: "not-used",
      role,
      sellerCode,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await db.session.create({
    data: {
      userId: user.id,
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      expiresAt: date("2027-01-01"),
    },
  });
  tokens.set(name, token);
  return user.id;
}

async function addContract(
  code: string,
  number: string,
  sellerCode: string,
  minimumMonthlyCents = 5_000_001,
) {
  await db.customer.create({
    data: {
      erpCode: code,
      companyName: `Synthetic ${number}`,
      sellerCode,
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Retail",
      creditLimitCents: 5_000_000,
      registeredOn: date("2026-01-01"),
      status: "ATIVO",
      erpUpdatedAt: date("2026-11-30"),
    },
  });
  await db.contract.create({
    data: {
      number,
      customerCode: code,
      startsOn: date("2026-01-01"),
      endsOn: date("2027-01-31"),
      noticeDays: 0,
      autoRenewal: false,
      paymentTermsDays: 30,
      minimumMonthlyCents,
      hasAmendment: false,
    },
  });
}

async function addWaitingOrder(createdByUserId: string, entries: string[]) {
  return db.order.create({
    data: {
      customerCode: "AC/10 #",
      createdByUserId,
      sellerCode: "A",
      status: "AWAITING_FINANCE",
      totalCents: 1_840_000,
      statusChanges: {
        create: entries.map((entry) => ({
          toStatus: "AWAITING_FINANCE" as const,
          fromStatus: "CREDIT_BLOCKED" as const,
          changedByUserId: createdByUserId,
          changedAt: new Date(entry),
        })),
      },
    },
  });
}

function get(who: string, path = "/api/v1/notices") {
  return request(app)
    .get(path)
    .set("Authorization", `Bearer ${tokens.get(who) ?? ""}`);
}

async function readNoticesAt(
  target: typeof app,
  day: string,
  role: "MANAGER" | "SELLER",
) {
  vi.setSystemTime(new Date(`${day}T03:00:00Z`));
  const { userId, token } = await createTestSession(db, {
    role,
    sellerCode: role === "SELLER" ? "A" : null,
  });
  try {
    const { body } = await request(target)
      .get("/api/v1/notices")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(body.asOf).toBe(day);
    return body.notices as { detail: string }[];
  } finally {
    await db.session.deleteMany({ where: { userId } });
    await db.user.delete({ where: { id: userId } });
  }
}

let sellerId: string;
let earlyOrder: string;
let recentOrder: string;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  db = createDatabase(postgres.url);
  vi.useFakeTimers({ toFake: ["Date"], now: decemberMonday });
  await signIn("manager", "MANAGER");
  await signIn("finance", "FINANCE");
  sellerId = await signIn("seller-a", "SELLER", "A");
  await signIn("seller-b", "SELLER", "B");
  await signIn("seller-empty", "SELLER", "");
  await signIn("seller-space", "SELLER", " ");
  await signIn("seller-none", "SELLER");
  await addContract("AC/10 #", "TEST-A", "A");
  await addContract("B", "TEST-B", "B");
  await addContract("LOW", "TEST-LOW", "A", 5_000_000);
  await addContract("EMPTY", "TEST-EMPTY", "");
  await addContract("SPACE", "TEST-SPACE", " ");
  await addContract("..", "TEST-DOT", "DOT");
  await signIn("seller-dot", "SELLER", "DOT");

  earlyOrder = (await addWaitingOrder(sellerId, ["2026-12-03T13:00:00Z"])).id;
  recentOrder = (
    await addWaitingOrder(sellerId, [
      "2026-12-02T13:00:00Z",
      "2026-12-05T02:59:59Z",
    ])
  ).id;
  await addWaitingOrder(sellerId, ["2026-12-10T13:00:00Z"]);
  app = createApp({
    database: db,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
      SESSION_TTL_HOURS: "24",
    }),
  });
});

afterAll(async () => {
  vi.useRealTimers();
  await db?.$disconnect();
  await postgres?.stop();
});

it("filters seller contracts by current portfolio and uses the approved links", async () => {
  const own = await get("seller-a").expect(200);
  expect(own.body.notices).toHaveLength(1);
  expect(own.body.notices[0]).toEqual({
    kind: "contract_notice",
    title: expect.any(String),
    detail: expect.any(String),
    referenceDate: "2027-01-31",
    link: "/clientes/AC%2F10%20%23",
  });
  expect(JSON.stringify(own.body)).toContain("TEST-A");

  const other = await get("seller-b").expect(200);
  expect(
    other.body.notices.map((notice: { link: string }) => notice.link),
  ).toEqual(["/clientes/B"]);
  const unroutable = await get("seller-dot").expect(200);
  expect(unroutable.body.notices[0]).toMatchObject({ link: "/clientes" });

  for (const seller of ["seller-empty", "seller-space", "seller-none"]) {
    const { body } = await get(seller).expect(200);
    expect(body.notices).toEqual([]);
  }
  await db.customer.update({
    where: { erpCode: "AC/10 #" },
    data: { sellerCode: "B" },
  });
  try {
    const former = await get("seller-a").expect(200);
    const current = await get("seller-b").expect(200);
    expect(former.body.notices).toEqual([]);
    expect(current.body.notices).toHaveLength(2);
  } finally {
    await db.customer.update({
      where: { erpCode: "AC/10 #" },
      data: { sellerCode: "A" },
    });
  }
});

it("shows the same qualifying contract only to the seller of its portfolio", async () => {
  const code = " PADDED ";
  const number = "TEST-PADDED";
  const { token, userId } = await createTestSession(db, {
    role: "SELLER",
    sellerCode: code,
  });
  tokens.set("seller-padded", token);
  await addContract("PADDED", number, code);
  await addContract("UNPADDED", "TEST-UNPADDED", "PADDED");

  try {
    const seller = await get("seller-padded").expect(200);
    expect(seller.body.notices).toEqual([
      expect.objectContaining({
        kind: "contract_notice",
        detail: expect.stringContaining(number),
        link: "/clientes/PADDED",
      }),
    ]);
    const finance = await get("finance").expect(200);
    expect(finance.body.notices).toEqual([
      expect.objectContaining({ kind: "order_waiting_finance" }),
    ]);
  } finally {
    await db.contract.deleteMany({
      where: { number: { in: [number, "TEST-UNPADDED"] } },
    });
    await db.customer.deleteMany({
      where: { erpCode: { in: ["PADDED", "UNPADDED"] } },
    });
    await db.session.deleteMany({ where: { userId } });
    await db.user.delete({ where: { id: userId } });
    tokens.delete("seller-padded");
  }
});

it.each(["MANAGER", "SELLER"] as const)(
  "S3-45-A3 opens the notice window of a stored 30-day contract with 60 notice days on its first day for %s",
  async (role) => {
    const code = "SHORT-TERM";
    const number = "TEST-SHORT-TERM";
    const startsOn = "2026-11-01";
    await addContract(code, number, "A");
    await db.contract.update({
      where: { number },
      data: {
        startsOn: date(startsOn),
        endsOn: date("2026-12-01"),
        noticeDays: 60,
      },
    });

    const noticeOn = async (day: string) => {
      const notices = await readNoticesAt(app, day, role);
      return notices.find((notice) => notice.detail.includes(number));
    };

    try {
      expect(await noticeOn(startsOn)).toMatchObject({
        kind: "contract_notice_overdue",
      });
      expect(await noticeOn("2026-10-31")).toBeUndefined();
    } finally {
      vi.setSystemTime(decemberMonday);
      await db.contract.delete({ where: { number } });
      await db.customer.delete({ where: { erpCode: code } });
    }
  },
);

it.each(["MANAGER", "SELLER"] as const)(
  "S3-45-A3 keeps the open notice window of a normal contract that starts later for %s",
  async (role) => {
    const code = "FUTURE-START";
    const number = "TEST-FUTURE-START";
    await addContract(code, number, "A");
    await db.contract.update({
      where: { number },
      data: {
        startsOn: date("2027-01-01"),
        endsOn: date("2027-04-01"),
        noticeDays: 60,
      },
    });

    try {
      const notices = await readNoticesAt(app, "2026-12-11", role);
      expect(
        notices.find((notice) => notice.detail.includes(number)),
      ).toMatchObject({ kind: "contract_notice", referenceDate: "2027-01-31" });
    } finally {
      vi.setSystemTime(decemberMonday);
      await db.contract.delete({ where: { number } });
      await db.customer.delete({ where: { erpCode: code } });
    }
  },
);

it.each([
  { days: "1", before: "2026-12-05", opens: "2026-12-06" },
  { days: "365", before: "2025-12-06", opens: "2025-12-07" },
])(
  "includes the opening day of the $days-day warning window",
  async ({ days, before, opens }) => {
    const number = "TEST-WINDOW";
    const code = "WINDOW";
    await addContract(code, number, "A", 5_000_000);
    await db.contract.update({
      where: { number },
      data: {
        startsOn: date("2025-01-01"),
        endsOn: date("2026-12-08"),
        noticeDays: 1,
      },
    });
    const target = createApp({
      database: db,
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: postgres?.url,
        LOG_LEVEL: "silent",
        CONTRACT_NOTICE_WARNING_DAYS: days,
      }),
    });
    try {
      for (const [day, kind] of [
        [before, null],
        [opens, "contract_notice"],
        ["2026-12-07", "contract_notice"],
        ["2026-12-08", "contract_notice_overdue"],
        ["2026-12-09", null],
      ] as const) {
        const notices = await readNoticesAt(target, day, "MANAGER");
        const notice = notices.find((item) => item.detail.includes(number));
        if (kind) {
          expect(notice).toMatchObject({ kind, referenceDate: "2026-12-07" });
        } else {
          expect(notice).toBeUndefined();
        }
      }
    } finally {
      vi.setSystemTime(decemberMonday);
      await db.contract.delete({ where: { number } });
      await db.customer.delete({ where: { erpCode: code } });
    }
  },
);

it("shows finance entries only after more than one weekday and sorts by reference date", async () => {
  const manager = await get("manager").expect(200);
  expect(manager.body.asOf).toBe("2026-12-07");
  expect(
    manager.body.notices.map((notice: { link: string }) => notice.link),
  ).toEqual([`/pedidos/${earlyOrder}`, ...Array<string>(5).fill("/contratos")]);
  const monday = await get("finance").expect(200);
  expect(monday.body.notices).toEqual([
    {
      kind: "order_waiting_finance",
      title: expect.any(String),
      detail: expect.any(String),
      referenceDate: "2026-12-03",
      link: `/pedidos/${earlyOrder}`,
    },
  ]);
  expect(JSON.stringify(monday.body)).toMatch(/R\$\s*18\.400,00/);
  expect(monday.body.notices[0].detail).toContain(", vendedor A, ");

  vi.setSystemTime(new Date("2026-12-08T03:00:00Z"));
  try {
    const tuesday = await get("finance").expect(200);
    expect(tuesday.body.asOf).toBe("2026-12-08");
    expect(tuesday.body.notices[1]).toMatchObject({
      referenceDate: "2026-12-04",
      link: `/pedidos/${recentOrder}`,
    });
    await db.order.update({
      where: { id: recentOrder },
      data: { status: "REJECTED" },
    });
    const afterExit = await get("finance").expect(200);
    expect(afterExit.body.notices).toHaveLength(1);
  } finally {
    await db.order.update({
      where: { id: recentOrder },
      data: { status: "AWAITING_FINANCE" },
    });
    vi.setSystemTime(decemberMonday);
  }
});

it("returns a generic 500 for a waiting order with missing history", async () => {
  const order = await addWaitingOrder(sellerId, []);
  try {
    const failed = await get("manager").expect(500);
    expect(failed.body).toMatchObject({ status: 500 });
    expect(failed.body).not.toHaveProperty("notices");
    expect(failed.text).not.toContain("Synthetic");
  } finally {
    await db.order.delete({ where: { id: order.id } });
  }
});
it("keeps the effective renewal window and deadline in sync across Recife midnight and expiry", async () => {
  await addContract("AMENDED", "TEST-AMENDED", "A");
  await db.contract.update({
    where: { number: "TEST-AMENDED" },
    data: {
      endsOn: date("2027-02-15"),
      noticeDays: 60,
      hasAmendment: true,
      autoRenewal: true,
    },
  });

  const check = async (
    clock: string,
    situation: string,
    kind: string | null,
  ) => {
    vi.setSystemTime(new Date(clock));
    await db.session.updateMany({
      data: { expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const { body: notices } = await get("manager").expect(200);
    const { body: list } = await get("manager", "/api/v1/contracts").expect(
      200,
    );
    const contract = list.contracts.find(
      (item: { number: string }) => item.number === "TEST-AMENDED",
    );
    const notice = notices.notices.find((item: { detail: string }) =>
      item.detail.includes("TEST-AMENDED"),
    );
    expect(notices.asOf).toBe(list.asOf);
    expect(contract).toMatchObject({ noticeDeadline: "2026-12-17", situation });
    if (kind)
      expect(notice).toMatchObject({
        kind,
        referenceDate: contract.noticeDeadline,
      });
    else expect(notice).toBeUndefined();
    return notices;
  };

  try {
    await db.contract.update({
      where: { number: "TEST-AMENDED" },
      data: { endsOn: date("2027-03-09"), noticeDays: 31 },
    });
    for (const [clock, expectedSituation] of [
      ["2026-12-08T02:59:59Z", "on_track"],
      ["2026-12-08T03:00:00Z", "notify_by"],
    ] as const) {
      vi.setSystemTime(new Date(clock));
      const { body: feed } = await get("manager").expect(200);
      const { body: list } = await get("manager", "/api/v1/contracts").expect(
        200,
      );
      expect(feed.asOf).toBe(list.asOf);
      expect(
        list.contracts.find(
          (item: { number: string }) => item.number === "TEST-AMENDED",
        )?.situation,
      ).toBe(expectedSituation);
      const notice = feed.notices.find((item: { detail: string }) =>
        item.detail.includes("TEST-AMENDED"),
      );
      const recent = feed.notices.find(
        (item: { link: string }) => item.link === `/pedidos/${recentOrder}`,
      );
      if (expectedSituation === "on_track") {
        expect(notice).toBeUndefined();
        expect(recent).toBeUndefined();
      } else {
        expect(notice).toMatchObject({ referenceDate: "2027-02-06" });
        expect(recent).toMatchObject({ referenceDate: "2026-12-04" });
      }
    }

    await db.contract.update({
      where: { number: "TEST-AMENDED" },
      data: { endsOn: date("2027-02-15"), noticeDays: 60 },
    });
    await check("2026-12-17T03:00:00Z", "notify_by", "contract_notice");
    await check(
      "2026-12-18T03:00:00Z",
      "notice_overdue",
      "contract_notice_overdue",
    );
    await check(
      "2027-02-15T03:00:00Z",
      "notice_overdue",
      "contract_notice_overdue",
    );
    // The contract renews automatically, so after its end it is renewed (develop,
    // show-renewed-contract-situation) and still gives no notice.
    await check("2027-02-16T03:00:00Z", "renewed_automatically", null);
  } finally {
    vi.setSystemTime(decemberMonday);
    await db.contract.delete({ where: { number: "TEST-AMENDED" } });
    await db.customer.delete({ where: { erpCode: "AMENDED" } });
  }
});
