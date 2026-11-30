import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const certificateFile = new URL(
  "../../certs/supabase-root-2021.crt",
  import.meta.url,
);

// DATABASE_URL points its sslrootcert at this file to verify the database.
// See openspec/specs/backend-foundation.
describe("database root certificate", () => {
  it("is a currently valid self-signed Supabase certificate authority", async () => {
    const certificate = new X509Certificate(await readFile(certificateFile));
    const now = Date.now();

    expect(certificate.ca).toBe(true);
    expect(certificate.subject).toContain("O=Supabase Inc");
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(Date.parse(certificate.validFrom)).toBeLessThanOrEqual(now);
    expect(Date.parse(certificate.validTo)).toBeGreaterThan(now);
  });

  it("holds no private key", async () => {
    const contents = await readFile(certificateFile, "utf8");

    expect(contents).not.toMatch(/PRIVATE KEY/);
  });
});
