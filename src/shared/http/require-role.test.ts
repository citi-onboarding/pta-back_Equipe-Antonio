import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { requireRole } from "./require-role.js";

describe("requireRole", () => {
  const guard = requireRole("MANAGER", "ADMIN");

  it("rejects unauthenticated requests with HTTP 401", () => {
    const next = vi.fn();
    expect(() =>
      guard({} as Request, { locals: {} } as Response, next),
    ).toThrow(expect.objectContaining({ status: 401 }));
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an unlisted role with HTTP 403", () => {
    const next = vi.fn();
    const response = {
      locals: { authenticatedUser: { role: "SELLER" } },
    } as Response;
    expect(() => guard({} as Request, response, next)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("allows a listed role", () => {
    const next = vi.fn();
    const response = {
      locals: { authenticatedUser: { role: "ADMIN" } },
    } as Response;
    guard({} as Request, response, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
