import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const dockerfile = new URL("../../Dockerfile", import.meta.url);

function readDockerfile(): Promise<string> {
  return readFile(dockerfile, "utf8");
}

// Railway builds this Dockerfile and rejects a BuildKit cache mount unless its
// id is a literal `s/<service-id>-<path>`, which would tie the image to one
// service. See docs/adr/0005-hosting-on-railway-and-supabase.md.
describe("production image delivery", () => {
  it("keeps the Dockerfile free of BuildKit cache mounts that Railway rejects", async () => {
    const contents = await readDockerfile();

    expect(contents).not.toMatch(/--mount=\S*type=cache/);
  });

  it("copies the database root certificate into the runtime stage", async () => {
    const contents = await readDockerfile();
    const runtimeStage = contents.slice(
      contents.indexOf("FROM runtime-base AS runtime"),
    );

    expect(runtimeStage).toMatch(/^COPY (?:--chown=\S+ )?certs \.\/certs$/m);
  });
});
