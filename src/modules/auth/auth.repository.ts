import type { Database } from "../../shared/database/create-database.js";
import type { Role } from "../../shared/database/generated/enums.js";

interface LoginUser {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
}

interface NewSession {
  userId: string;
  tokenDigest: string;
  expiresAt: Date;
}

export interface AuthRepository {
  findUserByEmail(email: string): Promise<LoginUser | null>;
  createSession(session: NewSession): Promise<void>;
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
  };
}
