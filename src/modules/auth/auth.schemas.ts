import { z } from "zod";

import { Role } from "../../shared/database/generated/enums.js";

export const loginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const bearerAuthorizationSchema = z
  .string()
  .regex(/^Bearer +[A-Za-z0-9_-]{43}$/i)
  .transform((header) => header.slice(7).trimStart());

export const currentUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  role: z.enum(Role),
});

export const loginResponseSchema = z.object({
  token: z.string().min(1),
  user: currentUserSchema,
});
