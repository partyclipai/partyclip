import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityLog, agents, companies, createDb, heartbeatRuns } from "@partyclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { agentService } from "../services/agents.ts";
import { companyService } from "../services/companies.ts";
import { streamEvents } from "../services/projections/replay.ts";

// M95: product delete paths vs the activity_log append-only trigger (migration 0076).
// On night2/M95 these document a known bug and are marked `it.fails`: deleting a company or an
// agent that has activity rows throws "activity_log is append-only: DELETE is not permitted".
// The -opt-* branches flip them to plain `it` with option-specific assertions.
// Option B (this branch, migration 0078): activity_log stays strictly append-only; company/agent
// deletion keeps their activity rows, which outlive them (activity_log has no FKs any more).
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

  it("delete company with activity: companyService.remove succeeds and keeps the company's activity rows", async () => {
    const { companyId } = await seedCompanyWithActivity();
    const removed = await companyService(db).remove(companyId);
    expect(removed?.id).toBe(companyId);
    await expect(db.select().from(companies).where(eq(companies.id, companyId))).resolves.toHaveLength(0);
    const kept = await db.select().from(activityLog).where(eq(activityLog.companyId, companyId));
    expect(kept.map((row) => row.action).sort()).toEqual(["agent.note", "company.created", "heartbeat.completed"]);
  });

  it("delete agent with activity: agentService.remove succeeds and keeps agent- and run-linked activity", async () => {
    const { companyId, agentId, runId } = await seedCompanyWithActivity();
    const removed = await agentService(db).remove(agentId);
    expect(removed?.id).toBe(agentId);
    await expect(db.select().from(agents).where(eq(agents.id, agentId))).resolves.toHaveLength(0);
    await expect(db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId))).resolves.toHaveLength(0);
    const kept = await db.select().from(activityLog).where(eq(activityLog.companyId, companyId));
    expect(kept).toHaveLength(3);
    expect(kept.find((row) => row.action === "agent.note")?.agentId).toBe(agentId);
    expect(kept.find((row) => row.action === "heartbeat.completed")?.runId).toBe(runId);
  });

  it("new activity rows must still reference an existing company, agent and run (FK-equivalent check)", async () => {
    const { companyId } = await seedCompanyWithActivity();
    const base = { actorId: "system", action: "x", entityType: "company", entityId: companyId };
    await expect(db.insert(activityLog).values({ ...base, companyId: randomUUID() })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(db.insert(activityLog).values({ ...base, companyId, agentId: randomUUID() })).rejects.toMatchObject({
      code: "23503",
    });
    await expect(db.insert(activityLog).values({ ...base, companyId, runId: randomUUID() })).rejects.toMatchObject({
      code: "23503",
    });
  });

  it("event replay skips rows of a deleted company unless includeDetached is set", async () => {
    const gone = await seedCompanyWithActivity();
    const kept = await seedCompanyWithActivity();
    await companyService(db).remove(gone.companyId);
    const collect = async (includeDetached: boolean) => {
      const ids = new Set<string>();
      for await (const event of streamEvents(db, { includeAll: true, includeDetached })) ids.add(event.companyId);
      return ids;
    };
    const live = await collect(false);
    expect(live.has(gone.companyId)).toBe(false);
    expect(live.has(kept.companyId)).toBe(true);
    const all = await collect(true);
    expect(all.has(gone.companyId)).toBe(true);
    expect(all.has(kept.companyId)).toBe(true);
  });

  it("activity_log stays strictly append-only: plain DELETE and UPDATE raise", async () => {
    const { companyId } = await seedCompanyWithActivity();
    await expect(db.delete(activityLog).where(eq(activityLog.companyId, companyId))).rejects.toThrow(
      /activity_log is append-only: DELETE is not permitted/,
    );
    await expect(
      db.update(activityLog).set({ action: "tampered" }).where(eq(activityLog.companyId, companyId)),
    ).rejects.toThrow(/activity_log is append-only: UPDATE is not permitted/);
  });
});
