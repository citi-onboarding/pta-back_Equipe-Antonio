import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchPath } from "../../scripts/container-health.mjs";

const moduleUrl = new URL("../../scripts/container-health.mjs", import.meta.url)
  .href;

let server: Server | undefined;

async function listen(handler: RequestListener): Promise<string> {
  server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  if (!server) return;
  server.closeAllConnections();
  server.close();
  await once(server, "close");
  server = undefined;
});

// The container smoke test exited 13 when a readiness request stayed pending
// with nothing keeping Node alive. See
// openspec/changes/archive/2026-11-30-bound-container-smoke-requests/design.md.
describe("container smoke test requests", () => {
  it("fails within its deadline, naming the path, when the API accepts and never answers", async () => {
    const origin = await listen(() => {
      // Accept the request and never respond.
    });

    await expect(
      fetchPath(origin, "/health/ready", { timeoutMs: 200 }),
    ).rejects.toThrow("/health/ready did not respond within 200 ms.");
  }, 2_000);

  it("resolves with the response when the API answers", async () => {
    const origin = await listen((_request, response) => {
      response.writeHead(200).end();
    });

    // A local answer can take longer than 200 ms on a loaded machine.
    const response = await fetchPath(origin, "/health/ready", {
      timeoutMs: 1_000,
    });

    expect(response.status).toBe(200);
  }, 2_000);

  it("keeps Node alive until the deadline when the pending request holds no handle", () => {
    // A fake fetch that never answers, holds no handle, and settles only on
    // abort: the condition behind exit 13. Run in a child process, because the
    // Vitest worker keeps its own handles alive.
    const script = `
      globalThis.fetch = (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      const { fetchPath } = await import(${JSON.stringify(moduleUrl)});
      await fetchPath("http://127.0.0.1:1", "/health/ready", { timeoutMs: 200 });
    `;

    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script],
      { encoding: "utf8", timeout: 5_000 },
    );

    expect(child.status).toBe(1);
    expect(child.stderr).toContain(
      "/health/ready did not respond within 200 ms.",
    );
  });

  // A deadline timer left armed after the request settles is referenced, so
  // it would hold the smoke test's process until the deadline. The child runs
  // with a 60-second deadline and must exit by itself well before it; the
  // error is caught so that only a live handle can keep the child running.
  it.each([
    {
      settles: "with a response",
      fakeFetch: "() => Promise.resolve(new Response(null, { status: 204 }))",
      expected: "settled 204",
    },
    {
      settles: "with another error",
      fakeFetch: '() => Promise.reject(new Error("connection refused"))',
      expected: "settled connection refused",
    },
  ])(
    "clears the deadline timer when the request settles $settles",
    ({ fakeFetch, expected }) => {
      const script = `
        globalThis.fetch = ${fakeFetch};
        const { fetchPath } = await import(${JSON.stringify(moduleUrl)});
        try {
          const response = await fetchPath("http://127.0.0.1:1", "/health/ready", {
            timeoutMs: 60_000,
          });
          console.log("settled " + response.status);
        } catch (error) {
          console.log("settled " + error.message);
        }
      `;

      const child = spawnSync(
        process.execPath,
        ["--input-type=module", "--eval", script],
        { encoding: "utf8", timeout: 10_000 },
      );

      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(child.stdout.trim()).toBe(expected);
    },
    15_000,
  );

  it("rethrows an error other than the deadline as the same error", async () => {
    const failure = new TypeError("fetch failed");
    vi.stubGlobal("fetch", () => Promise.reject(failure));

    await expect(
      fetchPath("http://127.0.0.1:1", "/health/ready", { timeoutMs: 1_000 }),
    ).rejects.toBe(failure);
  });
});
