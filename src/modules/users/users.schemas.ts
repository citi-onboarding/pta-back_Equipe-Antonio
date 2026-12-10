import { Role } from "../../shared/database/generated/enums.js";
import { z } from "../../shared/http/openapi-zod.js";

// `email` is any non-empty string on purpose: this is the administrator's audit
// view, so an odd stored value is shown instead of turning the list into a 500.
const userAccountSchema = z.object({
  id: z.uuid(),
  email: z.string().min(1),
  role: z.enum(Role),
  sellerCode: z.string().nullable(),
});

export const userListSchema = z
  .object({ users: z.array(userAccountSchema) })
  .openapi("UserList");
