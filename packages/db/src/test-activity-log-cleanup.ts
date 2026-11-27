import { sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { activityLog } from "./schema/activity_log.js";

/**
 * TEST HARNESS ONLY (M95 option B). activity_log is strictly append-only in
 * production (migration 0076); this lets DB test suites wipe it between tests.
 *
 * It runs `SET LOCAL session_replication_role = replica` inside its own
 * transaction, which skips ordinary triggers (the append-only ones included)
 * for that transaction only. It needs superuser, which the embedded test
 * Postgres user has. Nothing references activity_log, so skipping FK triggers
 * during this one DELETE is harmless.
 *
 * Refuses to run outside Vitest so it cannot be wired into product code by accident.
 */
export async function clearActivityLogForTests(db: Db): Promise<void> {
  if (!process.env.VITEST) {
    throw new Error("clearActivityLogForTests is test-harness only (process.env.VITEST is not set)");
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.delete(activityLog);
  });
}
