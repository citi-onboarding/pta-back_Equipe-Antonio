import { describe, expect, it, vi } from "vitest";

import { runRevokeUserSessionsCommand } from "./run-revoke-user-sessions-command.js";

const email = "seller@example.com";
const usage = "Usage: pnpm sessions:revoke <email>";

async function run(args: string[], revoke: () => Promise<number | null>) {
  const revokeByEmail = vi.fn(revoke);
  const lines: string[] = [];
  const exitCode = await runRevokeUserSessionsCommand({
    repository: { revokeByEmail },
    args,
    write: (line) => lines.push(line),
  });
  return { exitCode, lines, revokeByEmail };
}

describe("revoke user sessions command", () => {
  it.each([2, 0])("reports %d revoked sessions and succeeds", async (count) => {
    const result = await run([email], () => Promise.resolve(count));

    expect(result.exitCode).toBe(0);
    expect(result.lines).toEqual([`Revoked ${count} session(s).`]);
  });

  it("looks the email up in lower case, as sign-in does", async () => {
    const result = await run(["Seller@Example.COM"], () => Promise.resolve(1));

    expect(result.revokeByEmail).toHaveBeenCalledWith(email);
  });

  it("fails when no user has the email, without printing it", async () => {
    const result = await run([email], () => Promise.resolve(null));

    expect(result.exitCode).toBe(1);
    expect(result.lines).toEqual(["No user has that email."]);
  });

  it.each([
    ["no argument", []],
    ["two arguments", [email, "other@example.com"]],
    ["a value that is not an email", ["seller"]],
  ])("explains the usage and revokes nothing for %s", async (_case, args) => {
    const result = await run(args, () => Promise.resolve(1));

    expect(result.exitCode).toBe(1);
    expect(result.lines).toEqual([usage]);
    expect(result.revokeByEmail).not.toHaveBeenCalled();
  });

  it("answers a database failure with a fixed message", async () => {
    const result = await run([email], () =>
      Promise.reject(new Error(`connection refused for ${email}`)),
    );

    expect(result.exitCode).toBe(1);
    expect(result.lines).toEqual(["Could not revoke the sessions."]);
  });
});
