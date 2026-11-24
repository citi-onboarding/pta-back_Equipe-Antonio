import { Router } from "express";

import { validate } from "../../shared/http/validate.js";
import { loginRequestSchema } from "./auth.schemas.js";

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/login", validate({ body: loginRequestSchema }));

  return router;
}
