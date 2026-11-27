import { sql, type SQL } from "drizzle-orm";
import type { Db } from "./client.js";
import { activityLog } from "./schema/activity_log.js";

/**
 * Transaction-local opt-in that lets DELETE through the activity_log append-only
 * trigger (migration 0078). UPDATE stays forbidden. The setting is applied with
 * set_config(..., is_local => true), so it ends with the transaction and never
 * leaks to the next user of a pooled connection.
 */
export const ACTIVITY_LOG_PURGE_SETTING = "partyclip.activity_log_purge";

type SqlExecutor = { execute: (query: SQL) => PromiseLike<unknown> };

/** Call inside a transaction, before deleting activity_log rows in that transaction. */
export async function allowActivityLogPurgeInTransaction(tx: SqlExecutor): Promise<void> {
  await tx.execute(sql`select set_config(${ACTIVITY_LOG_PURGE_SETTING}, 'on', true)`);
}

/** Delete activity_log rows (all, or those matching `where`) in a dedicated opt-in transaction. */
export async function purgeActivityLog(db: Db, where?: SQL): Promise<void> {
  await db.transaction(async (tx) => {
    await allowActivityLogPurgeInTransaction(tx);
    if (where) await tx.delete(activityLog).where(where);
    else await tx.delete(activityLog);
  });
}
