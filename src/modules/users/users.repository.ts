import type { Database } from "../../shared/database/create-database.js";
import type { UsersReader } from "./users.router.js";

export function createUsersRepository(database: Database): UsersReader {
  return {
    async listUsers() {
      const users = await database.user.findMany({
        select: { id: true, email: true, role: true, sellerCode: true },
      });
      // Code point order, so the result does not depend on the database
      // collation. E-mails are unique, so no tie is possible.
      return users.sort((a, b) => (a.email < b.email ? -1 : 1));
    },
  };
}
