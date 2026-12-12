import { randomUUID } from "node:crypto";

import type { Logger } from "pino";

import { createCustomerRefreshRepository } from "../modules/customers/customers-refresh.repository.js";
import type { RefreshCustomer } from "../modules/customers/customers.router.js";
import {
  customerRecordResponseSchema,
  customerRefreshTooSoonType,
  customerRefreshUnavailableType,
  customerRefreshUserRateLimitType,
} from "../modules/customers/customers.schemas.js";
import type {
  createCustomersService,
  CustomerSession,
} from "../modules/customers/customers.service.js";
import {
  createErpSyncRepository,
  LeaseLostError,
} from "../modules/erp-sync/erp-sync.repository.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import {
  createErpClient,
  type ErpCustomer,
  type ErpReceivable,
} from "../shared/erp/erp-client.js";
import { HttpProblem } from "../shared/http/problem.js";
import { readErpCustomer } from "./read-erp-customer.js";

const refreshWindowMs = 120_000;
const userRefreshWindowMs = 60_000;
const erpBudgetMs = 15_000;
const leaseMs = 60_000;
const leaseWaitMs = 2_000;
const writeBudgetMs = 10_000;
// The longest wait the ERP client itself accepts before repeating a request
// (`maxClientRetryDelayMs` in erp-client.ts). A longer wait is left for the
// next round to meet and record with its own cap.
const refreshCooldownCapMs = 5 * 60_000;

/** Test overrides of the customer refresh; the server passes none. */
export interface CustomerRefreshOverrides {
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Refreshes one customer from the ERP. It lives here because it joins the ERP
 * client and the customers module.
 */
export function createCustomerRefresh({
  database,
  environment,
  records,
  logger,
  now,
  fetch = globalThis.fetch,
}: {
  database: Database;
  environment: Environment;
  records: Pick<ReturnType<typeof createCustomersService>, "getRecord">;
  logger: Pick<Logger, "warn">;
  now: () => Date;
  fetch?: typeof globalThis.fetch | undefined;
}): RefreshCustomer {
  const slots = createCustomerRefreshRepository(database);
  // The synchronization's own writers and turn, so a refresh and a round never
  // write at the same time.
  const sync = createErpSyncRepository(database, () => now().getTime());
  const { ERP_API_URL, ERP_API_KEY } = environment;
  const erp =
    ERP_API_URL && ERP_API_KEY
      ? createErpClient({
          baseUrl: ERP_API_URL,
          apiKey: ERP_API_KEY,
          fetch,
          // The deadlines are set and measured with the same clock.
          now: () => now().getTime(),
        })
      : undefined;

  // RN-08, from the stored data and before anything else: a seller refreshes
  // only a current customer, and learns nothing about any other code.
  async function authorize(session: CustomerSession, code: string) {
    try {
      const record = await records.getRecord(session, code);
      if (record.access === "FULL") return;
    } catch (error) {
      if (!(error instanceof HttpProblem) || error.status !== 403) throw error;
    }
    throw new HttpProblem(404, "Not Found", "Customer was not found.");
  }

  // A turn that cannot be released expires on its own, so the answer stands.
  async function releaseTurn(owner: string) {
    try {
      await sync.releaseLease(owner, now().getTime() + leaseWaitMs);
    } catch {
      logger.warn(
        { code: "CUSTOMER_REFRESH_TURN_NOT_RELEASED" },
        "A customer refresh could not release the synchronization turn.",
      );
    }
  }

  /**
   * Takes the synchronization turn, unless a round or another refresh has it.
   * `coolingDown` is read under the turn, so no round can record one meanwhile.
   */
  async function takeTurn(at: Date) {
    const owner = randomUUID();
    const acquired = await sync.acquireLease(
      owner,
      at,
      new Date(at.getTime() + leaseMs),
      at.getTime() + leaseWaitMs,
    );
    if (!acquired) return undefined;
    const release = () => releaseTurn(owner);
    try {
      const status = await sync.findStatus(now().getTime() + leaseWaitMs);
      const until = status?.cooldownUntil?.getTime();
      const coolingDown = until !== undefined && until > now().getTime();
      return { owner, release, coolingDown };
    } catch (error) {
      await release();
      throw error;
    }
  }

  /**
   * Records the wait the ERP asked of this refresh, under the turn it holds,
   * so other refreshes and rounds do not call the ERP before it ends (RN-15).
   * The answer stays 503 when it cannot be recorded.
   */
  async function recordWait(owner: string, retryAfterMs: number) {
    const at = now();
    const until = new Date(
      at.getTime() + Math.min(retryAfterMs, refreshCooldownCapMs),
    );
    try {
      await sync.extendCooldown(
        until,
        { owner, at },
        at.getTime() + leaseWaitMs,
      );
    } catch {
      logger.warn(
        { code: "CUSTOMER_REFRESH_COOLDOWN_NOT_RECORDED" },
        "A customer refresh could not record the ERP's wait.",
      );
    }
  }

  /** The 503 carries what the portal has stored, as the record read does. */
  async function unavailable(session: CustomerSession, code: string) {
    const parsed = customerRecordResponseSchema.safeParse(
      await records.getRecord(session, code),
    );
    // A ZodError would be answered as a client's 400 and carry the values.
    if (!parsed.success) {
      throw new Error("The stored customer record did not match its schema.");
    }
    const record = parsed.data;
    return new HttpProblem(
      503,
      "Service Unavailable",
      "The customer could not be refreshed now.",
      customerRefreshUnavailableType,
      { record },
    );
  }

  // The synchronization writers do not hide database errors, whose messages can
  // quote record values. Answers false when the turn was lost: nothing of the
  // refused write is kept.
  async function store(
    owner: string,
    attemptedAt: Date,
    customer: ErpCustomer,
    titles: readonly ErpReceivable[],
  ) {
    const lease = { owner, at: now() };
    const deadlineMs = lease.at.getTime() + writeBudgetMs;
    try {
      await sync.saveCustomerRefresh(
        customer,
        titles,
        attemptedAt,
        lease,
        deadlineMs,
      );
      return true;
    } catch (error) {
      if (error instanceof LeaseLostError) return false;
      throw new Error("The refreshed customer could not be saved.");
    }
  }

  return async (session, code) => {
    await authorize(session, code);
    if (!erp) throw await unavailable(session, code);
    const at = now();
    // A user over the limit is refused before taking the customer's window or
    // the synchronization turn, so repeated clicks never make a round skip.
    const userWaitMs = await slots.findUserRefreshWait(
      session.id,
      at,
      userRefreshWindowMs,
    );
    if (userWaitMs !== undefined) throw userRateLimited(userWaitMs);
    const claim = await slots.claim(code, at, refreshWindowMs);
    if (!claim.claimed) {
      throw tooSoon(claim.attemptedAt.getTime() + refreshWindowMs - +at);
    }

    // Without an ERP read the window is not spent.
    const giveWindowBack = () => slots.releaseClaim(code, at, refreshWindowMs);
    let turn: Awaited<ReturnType<typeof takeTurn>>;
    try {
      turn = await takeTurn(at);
    } catch (error) {
      // No ERP read was made. A failure to give the window back must not hide
      // the original error, which is answered as it was.
      await giveWindowBack().catch(() => undefined);
      throw error;
    }
    if (!turn) {
      await giveWindowBack();
      throw await unavailable(session, code);
    }
    try {
      if (turn.coolingDown) {
        await giveWindowBack();
        throw await unavailable(session, code);
      }
      let waitMs: number | undefined;
      try {
        waitMs = await slots.claimUserRefresh(
          session.id,
          now(),
          userRefreshWindowMs,
        );
      } catch (error) {
        await giveWindowBack().catch(() => undefined);
        throw error;
      }
      // Another instance admitted the same user in the meantime.
      if (waitMs !== undefined) {
        await giveWindowBack();
        throw userRateLimited(waitMs);
      }
      const read = await readErpCustomer(erp, logger, code, {
        deadlineMs: at.getTime() + erpBudgetMs,
      });
      if (!read.ok) {
        if (read.retryAfterMs !== undefined) {
          await recordWait(turn.owner, read.retryAfterMs);
        }
        throw await unavailable(session, code);
      }
      if (!(await store(turn.owner, at, read.customer, read.titles))) {
        throw await unavailable(session, code);
      }

      const record = await records.getRecord(session, code);
      return { ...record, refreshedAt: at.toISOString() };
    } finally {
      await turn.release();
    }
  };
}

function userRateLimited(waitMs: number): HttpProblem {
  const retryAfter = Math.min(
    userRefreshWindowMs / 1_000,
    Math.max(1, Math.ceil(waitMs / 1_000)),
  );
  return new HttpProblem(
    429,
    "Too Many Requests",
    "This user already started five customer refreshes in the last minute.",
    customerRefreshUserRateLimitType,
    { retryAfter },
    { "Retry-After": String(retryAfter) },
  );
}

function tooSoon(waitMs: number): HttpProblem {
  const retryAfter = Math.min(
    refreshWindowMs / 1_000,
    Math.max(1, Math.ceil(waitMs / 1_000)),
  );
  return new HttpProblem(
    429,
    "Too Many Requests",
    "This customer was refreshed a moment ago.",
    customerRefreshTooSoonType,
    { retryAfter },
    { "Retry-After": String(retryAfter) },
  );
}
