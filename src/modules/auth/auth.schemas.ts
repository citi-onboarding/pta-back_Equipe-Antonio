import { z } from "zod";

import { Role } from "../../shared/database/generated/enums.js";

export const loginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const loginResponseSchema = z.object({
  token: z.string().min(1),
  user: z.object({
    id: z.uuid(),
    email: z.email(),
    role: z.enum(Role),
  }),
});
