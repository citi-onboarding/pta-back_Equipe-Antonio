import {
  OpenApiGeneratorV31,
  OpenAPIRegistry,
} from "@asteasolutions/zod-to-openapi";
import { expect, it } from "vitest";

import { z } from "./openapi-zod.js";

it("includes Zod schema metadata in the generated OpenAPI components", () => {
  const registry = new OpenAPIRegistry();
  registry.register("Label", z.string().openapi({ example: "Sample" }));
  const generator = new OpenApiGeneratorV31(registry.definitions);

  expect(
    generator.generateComponents().components?.schemas?.Label,
  ).toMatchObject({
    type: "string",
    example: "Sample",
  });
});
