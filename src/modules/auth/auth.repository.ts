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

export interface AuthRepository {
  findUserByEmail(email: string): Promise<LoginUser | null>;
  createSession(session: NewSession): Promise<void>;
  renewSession(
    tokenDigest: string,
    at: Date,
    expiresAt: Date,
  ): Promise<SessionUser | null>;
  revokeSession(tokenDigest: string, at: Date): Promise<boolean>;
}

export function createAuthRepository(database: Database): AuthRepository {
  return {
    findUserByEmail(email) {
      return database.user.findUnique({
        where: { email },
        select: { id: true, email: true, passwordHash: true, role: true },
      });
    },
    async createSession(session) {
      await database.session.create({ data: session });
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
