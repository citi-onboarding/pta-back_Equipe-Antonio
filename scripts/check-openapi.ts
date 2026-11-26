import { readFile } from "node:fs/promises";

import { createApiContract } from "../src/app/create-api-contract.js";

const expected = `${JSON.stringify(createApiContract(), null, 2)}\n`;
const current = await readFile("openapi.json", "utf8");

if (current !== expected) {
  throw new Error(
    "openapi.json is stale. Run pnpm openapi:generate and commit the result.",
  );
}
