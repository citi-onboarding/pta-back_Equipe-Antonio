import type { Response } from "express";
import type { ZodType } from "zod";

// Red stub: the signature only, so the tests compile and fail on behavior.
export function sendValidated(
  _response: Response,
  _schema: ZodType,
  _body: unknown,
): void {
  throw new Error("Not implemented.");
}
