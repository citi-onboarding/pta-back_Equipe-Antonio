import { createServer, type Socket } from "node:net";

import { expect, it } from "vitest";

import { createDatabase } from "./create-database.js";

it("stops waiting for a PostgreSQL connection after the configured time", async () => {
  const sockets = new Set<Socket>();
  let closing = false;
  let connected = (): void => undefined;
  const connection = new Promise<void>((resolve) => {
    connected = resolve;
  });
  const server = createServer((socket) => {
    // A connection that arrives once cleanup has started is closed at once,
    // so it cannot keep the server open.
    if (closing) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    connected();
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
  const timers: ReturnType<typeof setTimeout>[] = [];
  function after<Value>(ms: number, value: Value): Promise<Value> {
    return new Promise((resolve) => {
      timers.push(setTimeout(resolve, ms, value));
    });
  }
  const query = database.$queryRaw`SELECT 1`;
  try {
    const queryOutcome = query.then(
      () => "resolved" as const,
      () => "rejected" as const,
    );
    // Before its first connection, Prisma compiles a WebAssembly module, which
    // blocks for more than a second on a loaded machine. The configured limit
    // starts with the connection, so the window does too. The ceiling only
    // bounds a connection that never arrives.
    const connectionOutcome = await Promise.race([
      connection.then(() => "connected" as const),
      after(5_000, "never connected" as const),
    ]);
    expect(connectionOutcome).toBe("connected");

    const queryResult = await Promise.race([
      queryOutcome,
      after(750, "late" as const),
    ]);
    expect(queryResult).toBe("rejected");
  } finally {
    closing = true;
    for (const timer of timers) clearTimeout(timer);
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
