import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { HttpProblem, notFoundHandler, problemHandler } from "./problem.js";

function responseDouble() {
  const response = {
    status: vi.fn(),
    type: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  return response as unknown as Response;
}

const request = {
  method: "GET",
  path: "/missing",
  originalUrl: "/missing",
  id: "request-id",
  log: { error: vi.fn() },
} as unknown as Request;

describe("problem handlers", () => {
  it("creates a 404 for unknown routes", () => {
    const next = vi.fn();
    notFoundHandler(request, responseDouble(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }));
  });

  it("serializes HttpProblem errors", () => {
    const response = responseDouble();
    problemHandler(
      new HttpProblem(409, "Conflict", "Already exists"),
      request,
      response,
      vi.fn(),
    );
    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ status: 409, requestId: "request-id" }),
    );
  });

  // 35.3: a problem raised in a service can carry its own headers.
  it("sends the headers of an HttpProblem", () => {
    const response = responseDouble();
    problemHandler(
      new HttpProblem(
        409,
        "Conflict",
        "Wait",
        "about:blank",
        {},
        { "Retry-After": "20" },
      ),
      request,
      response,
      vi.fn(),
    );
    expect(response.setHeader).toHaveBeenCalledExactlyOnceWith(
      "Retry-After",
      "20",
    );
    expect(response.status).toHaveBeenCalledWith(409);
  });

  it("serializes Zod errors without exposing internals", () => {
    const response = responseDouble();
    let error: unknown;
    try {
      z.object({ name: z.string() }).parse({});
    } catch (caught) {
      error = caught;
    }
    problemHandler(error, request, response, vi.fn());
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Validation Error" }),
    );
  });

  it("logs and hides unexpected errors", () => {
    const response = responseDouble();
    problemHandler(new Error("database secret"), request, response, vi.fn());
    expect(request.log.error).toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ detail: "An unexpected error occurred." }),
    );
  });
});

describe("problem handler and a request body that cannot be read", () => {
  // The shape of the errors raised by the JSON body reader of Express.
  function bodyError(type: string, status: number, body?: string) {
    return Object.assign(new SyntaxError("Expected property name"), {
      type,
      status,
      statusCode: status,
      expose: true,
      ...(body === undefined ? {} : { body }),
    });
  }

  function requestWithLog() {
    return {
      method: "POST",
      path: "/api/v1/auth/login",
      originalUrl: "/api/v1/auth/login",
      id: "request-id",
      log: { error: vi.fn() },
    } as unknown as Request & { log: { error: ReturnType<typeof vi.fn> } };
  }

  it.each([
    {
      name: "not valid JSON",
      error: () =>
        bodyError("entity.parse.failed", 400, '{"password":"segredo123",'),
      status: 400,
      detail: "The request body is not valid JSON.",
    },
    {
      name: "too large",
      error: () => bodyError("entity.too.large", 413),
      status: 413,
      detail: "The request body is too large.",
    },
    {
      name: "in an unsupported charset",
      error: () => bodyError("charset.unsupported", 415),
      status: 415,
      detail:
        "The request body uses an unsupported charset or content encoding.",
    },
    {
      name: "with an unsupported content encoding",
      error: () => bodyError("encoding.unsupported", 415),
      status: 415,
      detail:
        "The request body uses an unsupported charset or content encoding.",
    },
  ])(
    "answers $status with a fixed detail, without logging, when the body is $name",
    ({ error, status, detail }) => {
      const response = responseDouble();
      const incoming = requestWithLog();

      problemHandler(error(), incoming, response, vi.fn());

      expect(response.status).toHaveBeenCalledWith(status);
      expect(response.type).toHaveBeenCalledWith("application/problem+json");
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status,
          detail,
          instance: "/api/v1/auth/login",
          requestId: "request-id",
        }),
      );
      const sent = JSON.stringify(
        (response.json as ReturnType<typeof vi.fn>).mock.calls,
      );
      expect(sent).not.toContain("segredo123");
      expect(sent).not.toContain("Expected property name");
      expect(incoming.log.error).not.toHaveBeenCalled();
    },
  );

  it("keeps any other error that carries a client status as an unexpected 500 that is logged", () => {
    const response = responseDouble();
    const incoming = requestWithLog();
    const unrelated = Object.assign(new Error("something else"), {
      type: "other.failure",
      status: 400,
    });

    problemHandler(unrelated, incoming, response, vi.fn());

    expect(response.status).toHaveBeenCalledWith(500);
    expect(incoming.log.error).toHaveBeenCalledTimes(1);
  });

  it.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
    "never matches the inherited object member %s as a body reader type",
    (type) => {
      const response = responseDouble();
      const incoming = requestWithLog();

      problemHandler(
        Object.assign(new Error("inherited member"), { type }),
        incoming,
        response,
        vi.fn(),
      );

      expect(response.status).toHaveBeenCalledTimes(1);
      expect(response.status).toHaveBeenCalledWith(500);
      expect(incoming.log.error).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a body reader type with a status outside the known ones as a 500", () => {
    const response = responseDouble();
    const incoming = requestWithLog();

    problemHandler(
      bodyError("entity.parse.failed", 500),
      incoming,
      response,
      vi.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(500);
    expect(incoming.log.error).toHaveBeenCalledTimes(1);
  });
});
