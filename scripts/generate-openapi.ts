import { writeFile } from "node:fs/promises";

import { createApiContract } from "../src/app/create-api-contract.js";

await writeFile(
  "openapi.json",
  `${JSON.stringify(createApiContract(), null, 2)}\n`,
  "utf8",
);
