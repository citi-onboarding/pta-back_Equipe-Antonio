import { describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "./password.js";

const password = "test password with spaces";

describe("password hashing", () => {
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
