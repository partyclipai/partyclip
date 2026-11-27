import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACTIVITY_LOG_PURGE_SETTING, purgeActivityLog } from "./activity-log-purge.js";
import { applyPendingMigrations, ensurePostgresDatabase } from "./client.js";
import { activityLog } from "./schema/activity_log.js";
import * as schema from "./schema/index.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
  type EmbeddedPostgresTestDatabase,
} from "./test-embedded-postgres.js";

// M95 option A: migration 0078 (GUC-gated purge) on a fresh DB and on a DB already at 0076.

const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations", import.meta.url));
const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

type Sql = ReturnType<typeof postgres>;

async function seedCompanyWithActivity(sql: Sql, label: string): Promise<string> {
  const [company] = await sql<{ id: string }[]>`
    insert into companies (name, issue_prefix)
    values (${label}, ${`M${Math.random().toString(36).slice(2, 8).toUpperCase()}`})
    returning id`;
  await sql`
    insert into activity_log (company_id, actor_id, action, entity_type, entity_id)
    values (${company!.id}, 'system', 'company.created', 'company', ${company!.id}),
           (${company!.id}, 'system', 'company.updated', 'company', ${company!.id})`;
  return company!.id;
}

async function expectAppendOnly(sql: Sql, companyId: string) {
  await expect(sql`delete from activity_log where company_id = ${companyId}`).rejects.toThrow(
    /activity_log is append-only: DELETE is not permitted/,
  );
  await expect(
    sql.begin(async (tx) => {
      await tx.unsafe("select set_config($1, 'on', true)", [ACTIVITY_LOG_PURGE_SETTING]);
      await tx.unsafe("update activity_log set action = 'tampered' where company_id = $1", [companyId]);
    }),
  ).rejects.toThrow(/activity_log is append-only: UPDATE is not permitted/);
}

async function countActivity(sql: Sql, companyId: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from activity_log where company_id = ${companyId}`;
  return row!.n;
}

describeEmbeddedPostgres("activity_log GUC-gated purge (migration 0078)", () => {
  let tempDb: EmbeddedPostgresTestDatabase | null = null;
  let sql!: Sql;
  const tmpDirs: string[] = [];

  beforeAll(async () => {
    // Fresh instance: startEmbeddedPostgresTestDatabase applies every migration from 0000.
    tempDb = await startEmbeddedPostgresTestDatabase("partyclip-m95-guc-");
    sql = postgres(tempDb.connectionString, { max: 1, onnotice: () => {} });
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
    await tempDb?.cleanup();
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fresh DB from migration 0: 0078 is applied and the purge opt-in works", async () => {
    const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"));
    const [applied] = await sql<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
    expect(applied!.n).toBe(journal.entries.length);

    const companyId = await seedCompanyWithActivity(sql, "fresh");
    await expectAppendOnly(sql, companyId);
    expect(await countActivity(sql, companyId)).toBe(2);

    await sql.begin(async (tx) => {
      await tx.unsafe("select set_config($1, 'on', true)", [ACTIVITY_LOG_PURGE_SETTING]);
      await tx.unsafe("delete from activity_log where company_id = $1", [companyId]);
    });
    expect(await countActivity(sql, companyId)).toBe(0);
  });

  it("purgeActivityLog does not leak the setting to the next use of a pooled connection", async () => {
    const db = drizzle(sql, { schema }); // one-connection pool: same backend session throughout
    const [before] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
    const companyId = await seedCompanyWithActivity(sql, "leak");

    await purgeActivityLog(db, eq(activityLog.companyId, companyId));
    expect(await countActivity(sql, companyId)).toBe(0);

    const [after] = await sql<{ pid: number; value: string | null }[]>`
      select pg_backend_pid() as pid, current_setting(${ACTIVITY_LOG_PURGE_SETTING}, true) as value`;
    expect(after!.pid).toBe(before!.pid);
    expect(after!.value ?? "").not.toBe("on");

    const second = await seedCompanyWithActivity(sql, "leak-2");
    await expect(sql`delete from activity_log where company_id = ${second}`).rejects.toThrow(
      /activity_log is append-only: DELETE is not permitted/,
    );
    expect(await countActivity(sql, second)).toBe(2);
  });

  it("DB already at 0076: 0078 applies on top, keeps existing rows, then allows opt-in purge", async () => {
    // Second database in the same instance, migrated with a copy of the folder trimmed to <= 0076.
    const adminUrl = tempDb!.connectionString.replace(/\/partyclip$/, "/postgres");
    await ensurePostgresDatabase(adminUrl, "partyclip_at_0076");
    const url = tempDb!.connectionString.replace(/\/partyclip$/, "/partyclip_at_0076");

    const trimmed = fs.mkdtempSync(path.join(os.tmpdir(), "partyclip-m95-mig-"));
    tmpDirs.push(trimmed);
    fs.cpSync(MIGRATIONS_DIR, trimmed, { recursive: true });
    const journalPath = path.join(trimmed, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 76);
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const old = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(old), { migrationsFolder: trimmed });
      const [applied] = await old<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
      expect(applied!.n).toBe(77); // 0000..0076

      const companyId = await seedCompanyWithActivity(old, "at-0076");
      // Under 0076 the opt-in has no effect.
      await expect(
        old.begin(async (tx) => {
          await tx.unsafe("select set_config($1, 'on', true)", [ACTIVITY_LOG_PURGE_SETTING]);
          await tx.unsafe("delete from activity_log where company_id = $1", [companyId]);
        }),
      ).rejects.toThrow(/activity_log is append-only: DELETE is not permitted/);

      await applyPendingMigrations(url);
      const [after] = await old<{ n: number }[]>`select count(*)::int as n from drizzle.__drizzle_migrations`;
      const fullJournal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8"));
      expect(after!.n).toBe(fullJournal.entries.length);

      expect(await countActivity(old, companyId)).toBe(2);
      await expectAppendOnly(old, companyId);
      await old.begin(async (tx) => {
        await tx.unsafe("select set_config($1, 'on', true)", [ACTIVITY_LOG_PURGE_SETTING]);
        await tx.unsafe("delete from activity_log where company_id = $1", [companyId]);
      });
      expect(await countActivity(old, companyId)).toBe(0);
    } finally {
      await old.end();
    }
  }, 60_000);
});
