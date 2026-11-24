import { scrypt } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { hashPassword, verifyPassword } from "./password.js";

vi.mock("node:crypto", { spy: true });

const password = "test password with spaces";

describe("password hashing", () => {
  it.each([
    { operation: "hashing", run: () => hashPassword(password) },
    {
      operation: "verification",
      run: () =>
        verifyPassword(
          password,
          `scrypt-v1$${"a".repeat(32)}$${"b".repeat(128)}`,
        ),
    },
  ])("propagates an scrypt failure during $operation", async ({ run }) => {
    const failure = new Error("Key derivation failed");
    vi.mocked(scrypt).mockImplementationOnce(
      (_password, _salt, _keyLength, _options, callback) => {
        queueMicrotask(() => {
          callback(failure, Buffer.alloc(0));
        });
      },
    );

    await expect(run()).rejects.toBe(failure);
  });

  it("rejects an invalid stored hash", async () => {
    await expect(verifyPassword(password, "invalid")).resolves.toBe(false);
  });

  it("produces distinct hashes for the same password", async () => {
    const firstHash = await hashPassword(password);
    const secondHash = await hashPassword(password);

    expect(firstHash).not.toContain(password);
    expect(secondHash).not.toContain(password);
    expect(firstHash).not.toBe(secondHash);
  });

  it("accepts the original password", async () => {
    const hash = await hashPassword(password);

    await expect(verifyPassword(password, hash)).resolves.toBe(true);
  });

  it("rejects an incorrect password", async () => {
    const hash = await hashPassword(password);

    await expect(verifyPassword("different password", hash)).resolves.toBe(
      false,
    );
  });
});
