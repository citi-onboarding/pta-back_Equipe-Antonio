import type { Database } from "../../shared/database/create-database.js";
import type { Role } from "../../shared/database/generated/enums.js";

export interface SessionUser {
  id: string;
  email: string;
  role: Role;
}

interface LoginUser extends SessionUser {
  passwordHash: string;
}

interface NewSession {
  userId: string;
  tokenDigest: string;
  expiresAt: Date;
}

interface Attempt {
  key: string;
  failures: number;
  windowStartedAt: Date;
}

export interface LoginRepository {
  registerAttempts(
    keys: string[],
    at: Date,
    windowStartedAfter: Date,
  ): Promise<Attempt[]>;
  clearAttempts(key: string): Promise<void>;
  forgiveAttempt(key: string): Promise<void>;
  createSession(session: NewSession): Promise<void>;
}

export interface AuthRepository {
  withLoginTransaction<T>(
    run: (repository: LoginRepository) => Promise<T>,
  ): Promise<T>;
  findUserByEmail(email: string): Promise<LoginUser | null>;
  renewSession(
    tokenDigest: string,
    at: Date,
    expiresAt: Date,
  ): Promise<SessionUser | null>;
  revokeSession(tokenDigest: string, at: Date): Promise<boolean>;
}

export function createAuthRepository(database: Database): AuthRepository {
  return {
    withLoginTransaction(run) {
      return database.$transaction((tx) =>
        run({
          async createSession(session) {
            await tx.session.create({ data: session });
          },
          async registerAttempts(keys, at, cutoff) {
            await tx.$executeRaw`DELETE FROM "login_attempts" WHERE "window_started_at" <= ${cutoff}::timestamptz`;
            const attempts: Attempt[] = [];
            for (const key of keys) {
              const rows = await tx.$queryRaw<Attempt[]>`
              INSERT INTO "login_attempts" ("key", "failures", "window_started_at")
              VALUES (${key}, 1, ${at}::timestamptz)
              ON CONFLICT ("key") DO UPDATE SET
                "failures" = CASE WHEN "login_attempts"."window_started_at" <= ${cutoff}::timestamptz THEN 1 ELSE "login_attempts"."failures" + 1 END,
                "window_started_at" = CASE WHEN "login_attempts"."window_started_at" <= ${cutoff}::timestamptz THEN ${at}::timestamptz ELSE "login_attempts"."window_started_at" END
              RETURNING "key", "failures", "window_started_at" AS "windowStartedAt"`;
              attempts.push(...rows);
            }
            return attempts;
          },
          async clearAttempts(key) {
            await tx.loginAttempt.deleteMany({ where: { key } });
          },
          async forgiveAttempt(key) {
            await tx.$executeRaw`UPDATE "login_attempts" SET "failures" = GREATEST("failures" - 1, 0) WHERE "key" = ${key}`;
            await tx.loginAttempt.deleteMany({ where: { key, failures: 0 } });
          },
        }),
      );
    },
    findUserByEmail(email) {
      return database.user.findUnique({
        where: { email },
        select: { id: true, email: true, passwordHash: true, role: true },
      });
    },
    renewSession(tokenDigest, at, expiresAt) {
      return database.$transaction(async (transaction) => {
        const renewed = await transaction.session.updateMany({
          where: { tokenDigest, expiresAt: { gt: at } },
          data: { expiresAt },
        });
        if (renewed.count === 0) return null;

        const session = await transaction.session.findUniqueOrThrow({
          where: { tokenDigest },
          select: { user: { select: { id: true, email: true, role: true } } },
        });
        return session.user;
      });
    },
    async revokeSession(tokenDigest, at) {
      const deleted = await database.session.deleteMany({
        where: { tokenDigest, expiresAt: { gt: at } },
      });
      return deleted.count > 0;
    },
  };
}

/** Used by the operator command, not by the API. */
export function createSessionRevocationRepository(database: Database) {
  return {
    /** Returns how many sessions were revoked, or null for an unknown email. */
    async revokeByEmail(email: string): Promise<number | null> {
      const user = await database.user.findUnique({
        where: { email },
        select: { id: true },
      });
      if (!user) return null;

      const deleted = await database.session.deleteMany({
        where: { userId: user.id },
      });
      return deleted.count;
    },
  };
}

export type SessionRevocationRepository = ReturnType<
  typeof createSessionRevocationRepository
>;
