import { z } from "zod";

// The columns are PostgreSQL INTEGER. A larger value would fail at write time
// with a database error that blocks every later round on the same page.
export const int4 = z.int().min(-2_147_483_648).max(2_147_483_647);
