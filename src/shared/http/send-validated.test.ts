import express from "express";
import type { Response } from "express";
import request from "supertest";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { ZodError } from "zod";
import type { output } from "zod";

import { z } from "./openapi-zod.js";
import { problemHandler } from "./problem.js";
import { sendValidated } from "./send-validated.js";

const answerSchema = z.object({ code: z.string(), amountCents: z.int() });

const brokenAnswer = {
  code: "Construtora Maracatu 12.345.678/0001-90",
  amountCents: 0.5,
};

type LogError = (payload: { err: unknown }, message: string) => void;

function appSending(body: unknown, logError = vi.fn<LogError>()) {
  const app = express();
  app.use(
    (
      req: express.Request,
      _res: express.Response,
      next: express.NextFunction,
    ) => {
      Object.assign(req, { log: { error: logError } });
      next();
    },
  );
  app.get("/answer", (_request, response) => {
    sendValidated(response, answerSchema, body as output<typeof answerSchema>);
  });
  app.use(problemHandler);
  return app;
}

function errorThrownBy(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("sendValidated", () => {
  // Type assertions: they do nothing at run time and are proved by
  // `pnpm typecheck`, which includes the test files.
  it("ties the body type to the schema output", () => {
    expectTypeOf(sendValidated<typeof answerSchema>)
      .parameter(2)
      .toEqualTypeOf<{ code: string; amountCents: number }>();
    expectTypeOf<{ code: string }>().not.toExtend<
      output<typeof answerSchema>
    >();
  });
  it("sends only the schema keys of a body that matches the schema", async () => {
    const response = await request(
      appSending({
        code: "C0001",
        amountCents: 100,
        sellerEmail: "juliana@example.com",
      }),
    ).get("/answer");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ code: "C0001", amountCents: 100 });
  });

  it("throws a plain error with a fixed message and no cause, and sends nothing, when the body breaks the schema", () => {
    const json = vi.fn();

    const error = errorThrownBy(() => {
      sendValidated(
        { json } as unknown as Response,
        answerSchema,
        brokenAnswer,
      );
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ZodError);
    expect((error as Error).message).toBe(
      "A response did not match its schema.",
    );
    expect((error as Error).cause).toBeUndefined();
    expect(json).not.toHaveBeenCalled();
  });

  it("answers a generic 500 and logs the failure once without the body", async () => {
    const logError = vi.fn<LogError>();

    const response = await request(appSending(brokenAnswer, logError)).get(
      "/answer",
    );

    expect(response.status).toBe(500);
    expect(response.type).toBe("application/problem+json");
    expect(response.body).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      detail: "An unexpected error occurred.",
      instance: "/answer",
    });
    expect(logError).toHaveBeenCalledOnce();
    const logged = logError.mock.calls[0]?.[0].err;
    expect(logged).not.toBeInstanceOf(ZodError);
    expect((logged as Error).message).toBe(
      "A response did not match its schema.",
    );
    expect((logged as Error).cause).toBeUndefined();
  });
});
