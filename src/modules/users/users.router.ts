import { Router } from "express";

import type { Role } from "../../shared/database/generated/enums.js";
import { requireRole } from "../../shared/http/require-role.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { userListSchema } from "./users.schemas.js";

export interface UserAccount {
  id: string;
  email: string;
  role: Role;
  sellerCode: string | null;
}

export interface UsersReader {
  /** Every portal account, ordered by e-mail. */
  listUsers(): Promise<UserAccount[]>;
}

export function createUsersRouter(reader: UsersReader): Router {
  const router = Router();
  router.get("/", requireRole("ADMIN"), async (_request, response) => {
    const users = await reader.listUsers();
    sendValidated(response, userListSchema, { users });
  });
  return router;
}
