import { z } from "zod";

import type { SessionRevocationRepository } from "../modules/auth/auth.repository.js";

const argumentsSchema = z.tuple([z.email()]);

/** Never writes the email or a token: the output may end up in a shared log. */
export async function runRevokeUserSessionsCommand({
  repository,
  args,
  write,
}: {
  repository: SessionRevocationRepository;
  args: string[];
  write: (line: string) => void;
}): Promise<number> {
  const parsed = argumentsSchema.safeParse(args);
  if (!parsed.success) {
    write("Usage: pnpm sessions:revoke <email>");
    return 1;
  }

  try {
    const revoked = await repository.revokeByEmail(
      parsed.data[0].toLowerCase(),
    );
    if (revoked === null) {
      write("No user has that email.");
      return 1;
    }
    write(`Revoked ${String(revoked)} session(s).`);
    return 0;
  } catch {
    write("Could not revoke the sessions.");
    return 1;
  }
}
