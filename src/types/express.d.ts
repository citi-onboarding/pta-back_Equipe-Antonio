import type { Logger } from "pino";

import type { Role } from "../shared/database/generated/enums.js";

declare global {
  namespace Express {
    interface Request {
      id: string;
      log: Logger;
    }

    interface Locals {
      authenticatedUser?: { id: string; email: string; role: Role } | undefined;
    }
  }
}

export {};
