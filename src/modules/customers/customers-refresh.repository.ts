import type { Database } from "../../shared/database/create-database.js";

const userRefreshLimit = 10;

export type RefreshClaim =
  { claimed: true } | { claimed: false; attemptedAt: Date };

// As in the customer reads: a database message can quote record values, and the
// shared error handler logs it, so nothing of the original survives.
async function withoutDetails<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch {
    throw new Error("The customer refresh could not be recorded.");
  }
}

export function createCustomerRefreshRepository(database: Database) {
  const slots = {
    /**
     * Takes the customer's refresh window, in one statement so that two
     * processes cannot both take it. When refused, tells the stored attempt.
     */
    async claim(
      customerCode: string,
      at: Date,
      windowMs: number,
    ): Promise<RefreshClaim> {
      const freeSince = new Date(at.getTime() - windowMs);
      const taken = await database.$executeRaw`
        INSERT INTO customer_refreshes (customer_code, attempted_at)
        VALUES (${customerCode}, ${at})
        ON CONFLICT (customer_code) DO UPDATE SET attempted_at = ${at}
        WHERE customer_refreshes.attempted_at <= ${freeSince}`;
      if (taken > 0) return { claimed: true };
      const { attemptedAt } = await database.customerRefresh.findUniqueOrThrow({
        where: { customerCode },
        select: { attemptedAt: true },
      });
      return { claimed: false, attemptedAt };
    },
    async claimUserRefresh(
      userId: string,
      at: Date,
      windowMs: number,
    ): Promise<number | undefined> {
      const threshold = new Date(at.getTime() - windowMs);
      // Keep the ten newest starts, in admission order. A null last slot
      // means the window has not reached capacity yet.
      const starts = await database.$executeRaw`
        INSERT INTO customer_refresh_user_limits (user_id, started_at)
        VALUES (${userId}::uuid, ARRAY[${at}::timestamptz])
        ON CONFLICT (user_id) DO UPDATE
          SET started_at = EXCLUDED.started_at || customer_refresh_user_limits.started_at[1:${userRefreshLimit - 1}]
          WHERE customer_refresh_user_limits.started_at[${userRefreshLimit}] IS NULL
             OR customer_refresh_user_limits.started_at[${userRefreshLimit}] <= ${threshold}`;
      if (starts > 0) return undefined;
      const { startedAt } =
        await database.customerRefreshUserLimit.findUniqueOrThrow({
          where: { userId },
          select: { startedAt: true },
        });
      const oldest = startedAt[userRefreshLimit - 1];
      if (!oldest) throw new Error("The user refresh limit is incomplete.");
      return oldest.getTime() + windowMs - at.getTime();
    },
    /** Gives back the window this request took, when it made no ERP read. */
    async releaseClaim(
      customerCode: string,
      at: Date,
      windowMs: number,
    ): Promise<void> {
      await database.customerRefresh.updateMany({
        where: { customerCode, attemptedAt: at },
        data: { attemptedAt: new Date(at.getTime() - windowMs) },
      });
    },
    /** Dates the stored data: only after every write of a refresh succeeded. */
    async markRefreshed(customerCode: string, at: Date): Promise<void> {
      await database.customerRefresh.update({
        where: { customerCode },
        data: { refreshedAt: at },
      });
    },
  };

  return {
    claim: (...args: Parameters<typeof slots.claim>) =>
      withoutDetails(() => slots.claim(...args)),
    claimUserRefresh: (...args: Parameters<typeof slots.claimUserRefresh>) =>
      withoutDetails(() => slots.claimUserRefresh(...args)),
    releaseClaim: (...args: Parameters<typeof slots.releaseClaim>) =>
      withoutDetails(() => slots.releaseClaim(...args)),
    markRefreshed: (...args: Parameters<typeof slots.markRefreshed>) =>
      withoutDetails(() => slots.markRefreshed(...args)),
  };
}
