import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const dockerfile = new URL("../../Dockerfile", import.meta.url);

// Railway builds this Dockerfile and rejects a BuildKit cache mount unless its
// id is a literal `s/<service-id>-<path>`, which would tie the image to one
// service. See docs/adr/0003-hosting-on-railway-and-supabase.md.
describe("production image delivery", () => {
  it("keeps the Dockerfile free of BuildKit cache mounts that Railway rejects", async () => {
    const contents = await readFile(dockerfile, "utf8");

    expect(contents).not.toMatch(/--mount=\S*type=cache/);
  });
});
