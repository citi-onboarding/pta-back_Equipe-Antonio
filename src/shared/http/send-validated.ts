import type { Response } from "express";
import type { output, ZodType } from "zod";

/**
 * Sends a body only when it matches its schema, with the keys the schema
 * declares. A mismatch is a server fault, so it must not surface as a
 * ZodError, which the problem handler answers as a client 400 that names the
 * schema's fields. The error has a fixed message and no cause, so the problem
 * handler logs it without any part of the body and answers a generic 500.
 * The body is typed by the schema's output, which equals its input for
 * response schemas because none of them uses transform, default or coerce.
 */
export function sendValidated<S extends ZodType>(
  response: Response,
  schema: S,
  body: output<S>,
): void {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new Error("A response did not match its schema.");
  }
  response.json(result.data);
}
