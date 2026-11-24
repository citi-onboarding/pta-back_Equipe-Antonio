import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface PasswordModule {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, hash: string): Promise<boolean>;
}

async function loadPasswordModule(): Promise<PasswordModule> {
  expect(existsSync(new URL("./password.ts", import.meta.url))).toBe(true);
  const modulePath = "./password.ts";
  return import(modulePath);
}

const password = "test password with spaces";

describe("password hashing", () => {
  it("produces distinct hashes for the same password", async () => {
    const { hashPassword } = await loadPasswordModule();
    const firstHash = await hashPassword(password);
    const secondHash = await hashPassword(password);

    expect(firstHash).not.toContain(password);
    expect(secondHash).not.toContain(password);
    expect(firstHash).not.toBe(secondHash);
  });

  it("accepts the original password", async () => {
    const { hashPassword, verifyPassword } = await loadPasswordModule();
    const hash = await hashPassword(password);

    await expect(verifyPassword(password, hash)).resolves.toBe(true);
  });

  it("rejects an incorrect password", async () => {
    const { hashPassword, verifyPassword } = await loadPasswordModule();
    const hash = await hashPassword(password);

    await expect(verifyPassword("different password", hash)).resolves.toBe(
      false,
    );
  });
});
