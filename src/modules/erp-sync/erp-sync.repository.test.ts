import { describe, expectTypeOf, it } from "vitest";

import type {
  createErpSyncRepository,
  Lease,
  PageCheckpoint,
} from "./erp-sync.repository.js";

type ErpSyncRepository = ReturnType<typeof createErpSyncRepository>;

// Type assertions: they do nothing at run time and are proved by
// `pnpm typecheck`, which includes the test files.
describe("ERP sync repository types", () => {
  it("requires the lease to save a customer page", () => {
    expectTypeOf<ErpSyncRepository["saveCustomers"]>()
      .parameter(2)
      .toEqualTypeOf<Lease>();

    const checkpoint: PageCheckpoint = { updatedSince: null, nextPage: 1 };
    // Never called: it only has to fail to compile without the lease.
    const saveWithoutLease = (repository: ErpSyncRepository) =>
      // @ts-expect-error A customer page cannot be saved without the lease.
      repository.saveCustomers([], checkpoint);
    expectTypeOf(saveWithoutLease).toBeFunction();
  });
});
