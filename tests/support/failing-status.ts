import type { Database } from "../../src/shared/database/create-database.js";
import type { OrderStatus } from "../../src/shared/database/generated/enums.js";

/** While `run` runs, the history insert of these statuses fails. */
export async function failingStatus(
  database: Database,
  statuses: OrderStatus[],
  run: () => Promise<void>,
) {
  const list = statuses.map((status) => `'${status}'`).join(", ");
  await database.$executeRawUnsafe(`
    CREATE FUNCTION fail_send_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW.to_status IN (${list}) THEN
        RAISE EXCEPTION 'synthetic-database-secret';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  await database.$executeRawUnsafe(`
    CREATE TRIGGER fail_send_audit BEFORE INSERT ON order_status_changes
    FOR EACH ROW EXECUTE FUNCTION fail_send_audit()`);
  try {
    await run();
  } finally {
    await database.$executeRawUnsafe(
      "DROP TRIGGER fail_send_audit ON order_status_changes",
    );
    await database.$executeRawUnsafe("DROP FUNCTION fail_send_audit()");
  }
}
