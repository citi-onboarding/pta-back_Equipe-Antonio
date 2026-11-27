import { createServer, type Socket } from "node:net";

import { expect, it } from "vitest";

import { createDatabase } from "./create-database.js";

it("stops waiting for a PostgreSQL connection after the configured time", async () => {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The test server did not expose a TCP port.");
  }

  const database = createDatabase(
    `postgresql://postgres:postgres@127.0.0.1:${address.port}/erp_sync_test`,
    250,
  );
  const query = database.$queryRaw`SELECT 1`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const settled = await Promise.race([
      query.then(
        () => "resolved" as const,
        () => "rejected" as const,
      ),
      new Promise<"late">((resolve) => {
        timer = setTimeout(() => {
          resolve("late");
        }, 750);
      }),
    ]);
    expect(settled).toBe("rejected");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    await query.catch(() => undefined);
    await database.$disconnect();
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  }
}, 10_000);

it("creates a Prisma client from the configured database URL", async () => {
  const database = createDatabase();
  try {
    expect(typeof database.$connect).toBe("function");
    expect(typeof database.user.findUnique).toBe("function");
  } finally {
    await database.$disconnect();
  }
});
