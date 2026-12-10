import type { RequestHandler } from "express";

/** Keeps browsers and intermediate caches from storing the response. */
export const noStore: RequestHandler = (_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  next();
};
