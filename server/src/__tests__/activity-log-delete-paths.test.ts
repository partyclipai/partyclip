import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  agents,
  allowActivityLogPurgeInTransaction,
  companies,
  createDb,
  heartbeatRuns,
} from "@partyclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { agentService } from "../services/agents.ts";
import { companyService } from "../services/companies.ts";

// M95: product delete paths vs the activity_log append-only trigger (migration 0076).
// On night2/M95 these document a known bug and are marked `it.fails`: deleting a company or an
// agent that has activity rows throws "activity_log is append-only: DELETE is not permitted".
// The -opt-* branches flip them to plain `it` with option-specific assertions.
// Option A (this branch, migration 0078): DELETE is allowed only inside a transaction that called
// allowActivityLogPurgeInTransaction(); UPDATE is always rejected.
// No afterEach cleanup: every test uses fresh ids, so nothing here deletes from activity_log.

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping activity_log delete-path tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

describeEmbeddedPostgres("activity_log delete paths (M95)", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("partyclip-m95-delete-paths-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seedCompanyWithActivity() {
    const companyId = randomUUID();
    const agentId = randomUUID();
    const runId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "M95 Co",
      issuePrefix: `M${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "Auditor",
      role: "engineer",
      status: "active",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    });
    await db.insert(heartbeatRuns).values({
      id: runId,
      companyId,
      agentId,
      invocationSource: "assignment",
      status: "completed",
      contextSnapshot: {},
    });
    await db.insert(activityLog).values([
      {
        companyId,
        actorType: "user",
        actorId: "board",
        action: "company.created",
        entityType: "company",
        entityId: companyId,
      },
      {
        companyId,
        actorType: "agent",
        actorId: agentId,
        action: "agent.note",
        entityType: "agent",
        entityId: agentId,
        agentId,
      },
      {
        companyId,
        actorType: "system",
        actorId: "system",
        action: "heartbeat.completed",
        entityType: "run",
        entityId: runId,
        runId,
      },
    ]);
    return { companyId, agentId, runId };
  }

  it("delete company with activity: companyService.remove succeeds and removes the company's activity", async () => {
    const { companyId } = await seedCompanyWithActivity();
    const other = await seedCompanyWithActivity();
    const removed = await companyService(db).remove(companyId);
    expect(removed?.id).toBe(companyId);
    await expect(db.select().from(companies).where(eq(companies.id, companyId))).resolves.toHaveLength(0);
    await expect(db.select().from(activityLog).where(eq(activityLog.companyId, companyId))).resolves.toHaveLength(0);
    await expect(
      db.select().from(activityLog).where(eq(activityLog.companyId, other.companyId)),
    ).resolves.toHaveLength(3);
  });

  it("delete agent with activity: agentService.remove succeeds and removes agent- and run-linked activity", async () => {
    const { companyId, agentId } = await seedCompanyWithActivity();
    const removed = await agentService(db).remove(agentId);
    expect(removed?.id).toBe(agentId);
    await expect(db.select().from(agents).where(eq(agents.id, agentId))).resolves.toHaveLength(0);
    const remaining = await db.select().from(activityLog).where(eq(activityLog.companyId, companyId));
    expect(remaining.map((row) => row.action)).toEqual(["company.created"]);
  });

  it("UPDATE is rejected even inside a purge-enabled transaction", async () => {
    const { companyId } = await seedCompanyWithActivity();
    await expect(
      db.transaction(async (tx) => {
        await allowActivityLogPurgeInTransaction(tx);
        await tx.update(activityLog).set({ action: "tampered" }).where(eq(activityLog.companyId, companyId));
      }),
    ).rejects.toThrow(/activity_log is append-only: UPDATE is not permitted/);
    const rows = await db.select().from(activityLog).where(eq(activityLog.companyId, companyId));
    expect(rows.some((row) => row.action === "tampered")).toBe(false);
  });

  it("a rolled-back purge transaction keeps the rows", async () => {
    const { companyId } = await seedCompanyWithActivity();
    await expect(
      db.transaction(async (tx) => {
        await allowActivityLogPurgeInTransaction(tx);
        await tx.delete(activityLog).where(eq(activityLog.companyId, companyId));
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    await expect(db.select().from(activityLog).where(eq(activityLog.companyId, companyId))).resolves.toHaveLength(3);
  });

  it("plain DELETE and UPDATE on activity_log still raise (no opt-in)", async () => {
    const { companyId } = await seedCompanyWithActivity();
    await expect(db.delete(activityLog).where(eq(activityLog.companyId, companyId))).rejects.toThrow(
      /activity_log is append-only: DELETE is not permitted/,
    );
    await expect(
      db.update(activityLog).set({ action: "tampered" }).where(eq(activityLog.companyId, companyId)),
    ).rejects.toThrow(/activity_log is append-only: UPDATE is not permitted/);
  });
});
