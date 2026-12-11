import type { Request, RequestHandler, Response } from "express";

/** Runs a middleware from inside a handler and fails with what it passes on. */
export function applyMiddleware(
  middleware: RequestHandler,
  request: Request,
  response: Response,
): Promise<void> {
  return new Promise((resolve, reject) => {
    void middleware(request, response, (error?: unknown) => {
      if (error === undefined) resolve();
      else if (error instanceof Error) reject(error);
      else reject(new Error("The request was not let through."));
    });
  });
}
