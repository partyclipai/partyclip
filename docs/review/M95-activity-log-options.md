# M95 — `activity_log` append-only trigger vs delete paths: options A / B / C

Status: options A and B are implemented and tested on local branches. **Not chosen.** This is a
design decision for the maintainer. Base: `night2/M83` @ `4d273419`.

| branch | content |
|---|---|
| `night2/M95` | baseline, classification, 2 `it.fails` tests pinning the bug, this doc, REVIVE.md §10 |
| `night2/M95-opt-guc-purge` | **A**: migration 0078 makes DELETE need a transaction-local opt-in; UPDATE stays forbidden |
| `night2/M95-opt-soft-delete` | **B**: migration 0078 detaches activity_log's FKs; activity_log stays strictly append-only; test-only cleanup bypass |

## 1. The problem

`packages/db/src/migrations/0076_activity_log_append_only.sql` (PartyClip commit `8bb09781`) adds
BEFORE UPDATE / BEFORE DELETE row triggers on `activity_log` that always raise
`activity_log is append-only: % is not permitted`. Two product code paths and the upstream test
cleanup still delete activity rows:

- `server/src/services/companies.ts` `remove()` (`DELETE /api/companies/:id`) deletes the
  company's activity rows. It has to, because `activity_log.company_id` is a NOT NULL FK.
- `server/src/services/agents.ts` `remove()` (`DELETE /api/agents/:id`) deletes rows linked to
  the agent or its runs (FKs `agent_id` and `run_id`).
- 12 server test files call `db.delete(activityLog)` in `afterEach`/`beforeEach`/`afterAll`, or
  inline between phases.

So on any DB migrated past 0076, deleting a company or agent that has any activity throws, and
the transaction rolls back. In practice that is every company and every agent.

## 2. Baseline on `night2/M95` (reproduced)

Command: full server suite, continue-on-failure. That is the bulk run, excluding the serialized
suites, plus each of the 79 serialized suites with `--pool=forks --poolOptions.forks.isolate=true`,
exactly as `scripts/run-vitest-stable.mjs` does it. It runs after
`pnpm install --frozen-lockfile && pnpm -r build`.

Totals: **242 files, 1560 passed / 85 failed / 1 skipped**. The 85 failures are the 84 below plus
`environment-live-ssh.test.ts`, which fails because there is no sshd on this box (known from
M83). This matches M83: 1036 + 520 = 1556 passed, plus the forbidden-tokens fix, plus the 3 new
M95 tests.

Note: an earlier run without `pnpm -r build` also failed 6 suites with
`Failed to resolve entry for package "@partyclipai/plugin-sdk"` (no `dist/`). The build is a
prerequisite. That is not an activity_log issue.

| file (`server/src/__tests__/`) | pass/fail | DELETE error ¹ | knock-on ² | cause |
|---|---|---|---|---|
| activity-service.test.ts | 0/5 | 4 | 1 | test cleanup |
| cleanup-removal-service.test.ts | 0/2 | 2 | 0 | **product delete path** (`agentService.remove`, `companyService.remove`) + cleanup |
| heartbeat-dependency-scheduling.test.ts | 0/5 | 5 | 0 | test cleanup |
| heartbeat-local-environment.test.ts | 0/1 | 1 | 0 | test cleanup |
| heartbeat-process-recovery.test.ts | 2/35 | 16 | 19 | test cleanup |
| heartbeat-stale-queue-invalidation.test.ts | 3/2 | 2 | 0 | test cleanup |
| issue-stale-execution-lock-routes.test.ts | 0/3 | 3 | 0 | test cleanup |
| issues-service.test.ts | 21/17 | 17 | 0 | test cleanup |
| plugin-orchestration-apis.test.ts | 0/5 | 5 | 0 | test cleanup |
| routines-e2e.test.ts | 0/4 | 3 | 1 | test cleanup |
| routines-service.test.ts | 19/4 | 4 | 0 | test cleanup |
| user-profile-routes.test.ts | 0/1 | 1 | 0 | test cleanup |
| **total (12 files)** | **84** | **63** | **21** | 2 product + 82 test cleanup |

¹ The first failure message is `PostgresError: activity_log is append-only: DELETE is not permitted`.<br>
² The first failure message is something else, for example `expected 2 to be 1`,
`expected 9 to be 1`, `duplicate key … instance_settings_singleton_key_idx` or
`STACK_TRACE_ERROR`. These are rows left behind by an earlier failed cleanup.

M83 said "13 files". The real count is 12, and M83's own list also names 12.

**Classification method (an experiment, not guesswork).** On the option A tree, the two service
changes were reverted temporarily (not committed) and the test-cleanup changes were kept. Only
the 2 `cleanup-removal-service` tests still failed. So 2 failures are caused by the product
delete paths, and 82 by test cleanup or its knock-on effects.

### New tests on `night2/M95`

`server/src/__tests__/activity-log-delete-paths.test.ts` has 3 tests, and all 3 pass, so the
suite is no worse:

- `it.fails("delete company with activity: companyService.remove succeeds (blocked by 0076 today)")`
- `it.fails("delete agent with activity: agentService.remove succeeds (blocked by 0076 today)")`
- `it("0076 baseline: plain DELETE and UPDATE on activity_log raise")`

Each option branch flips the two `it.fails` to plain `it`. They fail on `night2/M95` and pass on
the option branch.

## 3. Option A — GUC-gated purge (`night2/M95-opt-guc-purge`)

**Migration `0078_activity_log_guc_purge.sql`** (0076 is not edited) only does
`CREATE OR REPLACE FUNCTION activity_log_block_mutation()`. The 0076 triggers stay. The new body:

- UPDATE always raises.
- DELETE raises unless `current_setting('partyclip.activity_log_purge', true) = 'on'`.

**Helper `packages/db/src/activity-log-purge.ts`** (exported from `@partyclipai/db`):

- `allowActivityLogPurgeInTransaction(tx)` runs `select set_config('partyclip.activity_log_purge','on', true)`.
  That is the same as `SET LOCAL`, so the setting ends with the transaction.
- `purgeActivityLog(db, where?)` runs the opt-in and the DELETE in a dedicated transaction.

**Product.** `companies.remove` and `agents.remove` call `allowActivityLogPurgeInTransaction(tx)`
inside their existing transaction, right before their `tx.delete(activityLog)`. That is +2 lines
each.

**Tests.** The 12 cleanup files go from `db.delete(activityLog)` to `purgeActivityLog(db)`.
`activity-log-delete-paths.test.ts` has 5 tests:

- company delete succeeds and removes only that company's activity.
- agent delete succeeds and removes the agent- and run-linked rows, keeping the company row.
- UPDATE raises even inside a purge-enabled transaction.
- a rolled-back purge transaction keeps the rows.
- plain DELETE/UPDATE without opt-in still raise.

`packages/db/src/activity-log-append-only.test.ts` has 3 tests:

- a fresh DB from 0000 has 0078 applied, and the opt-in works.
- **no leak**: on a 1-connection pool (same `pg_backend_pid`), the setting is not `on` after
  `purgeActivityLog`, and a plain DELETE raises again.
- **DB already at 0076**: a second database is migrated with the folder trimmed to ≤0076. There
  the opt-in has no effect. Then `applyPendingMigrations` applies 0077 and 0078, the rows are
  kept, and the opt-in now works.

## 4. Option B — keep strict append-only and detach (`night2/M95-opt-soft-delete`)

**Why "detach" and not a soft-delete column.** The brief allowed either one: whichever needs the
smaller migration on the existing schema.

- A true soft-delete (`deleted_at` on `companies`/`agents`) needs a migration plus a filter on
  every read path. That is 22 `from(companies)` in 15 files, 36 `from(agents)` in 16 files, 10
  joins, and every company-scoped child read, because the children survive too. The schema has
  66 non-cascading FKs to `companies.id` and 43 to `agents.id`. It also changes what
  `DELETE /api/companies/:id` means.
- What forces the delete paths to remove activity rows is only activity_log's own 3 FKs
  (`company_id` NOT NULL, `agent_id`, `run_id`). Dropping those lets the existing hard-delete
  paths work unchanged, apart from no longer touching activity_log. The audit rows outlive their
  subjects with dangling ids, as tombstones.

**Migration `0078_activity_log_detach_fks.sql`:**

- It drops `activity_log_company_id_companies_id_fk`, `activity_log_agent_id_agents_id_fk` and
  `activity_log_run_id_heartbeat_runs_id_fk`.
- It adds a BEFORE INSERT trigger, `activity_log_check_refs`. The trigger keeps insert-time
  integrity: a new row must point at an existing company, agent and run, and a violation raises
  SQLSTATE 23503, the same code as an FK.
- 0076 is untouched, so UPDATE and DELETE always raise in production.

The Drizzle schema `activity_log.ts` drops the three `.references()` calls so it matches the DB.

**Product.** `companies.remove` and `agents.remove` no longer delete activity rows.
`projections/replay.ts` `streamEvents` now skips rows whose company no longer exists, unless
`includeDetached: true` is passed.

**Test-only cleanup.** `packages/db/src/test-activity-log-cleanup.ts` provides
`clearActivityLogForTests(db)`. It sits next to `startEmbeddedPostgresTestDatabase`, which is
the existing test harness and is already exported the same way.

- It runs `SET LOCAL session_replication_role = replica` in its own transaction, which skips
  triggers for that transaction only. That needs superuser, which the embedded test user has.
- It throws unless `process.env.VITEST` is set.
- Nothing references activity_log, so skipping FK triggers during that single DELETE is safe.

**Queries that must now account for detached rows.** I audited every `from(activityLog)` in
`server/src`:

| query | scoped by | effect of detached rows | action |
|---|---|---|---|
| `projections/replay.ts` `streamEvents` / `replayProjector` | optional companyId | would replay events of deleted companies | **filtered** (`includeDetached` opt-in), test covers it |
| `activity.ts` list (company feed), run summaries, `runsForIssue` | companyId (+ issue/run id) | a deleted company is unreachable (access check). After an agent delete, its rows stay in the company feed with a dangling `agentId`, which is the intended audit trail | none. Covered by the delete-agent test (rows kept, ids preserved) |
| `activity.ts` `forIssue` | issue id | the issue is deleted with its company; agent deletion only nulls the assignee | none |
| `issues.ts` (2), `heartbeat.ts` (1), `costs.ts` (1) | companyId / issue / run | same as above | none |
| `routes/user-profiles.ts` (3) | companyId + actor | company-scoped | none |
| inserts (`activity-log.ts`, `patches.ts`, `events/bus.ts`, `activity.ts`) | — | the new insert trigger rejects rows pointing at a missing company, agent or run, as the FK did | covered (23503 test) |

No activity_log reader joins activity_log to `agents`/`companies`/`heartbeat_runs`, so no
inner join silently drops rows.

**Tests.**

- `activity-log-delete-paths.test.ts` has 5 tests: company delete keeps all 3 rows; agent delete
  keeps all 3 and preserves `agent_id`/`run_id`; inserts with a missing company, agent or run
  are rejected with 23503; replay skips rows of a deleted company unless `includeDetached`; plain
  DELETE/UPDATE raise.
- `cleanup-removal-service.test.ts` now asserts that activity rows are **kept** (1 instead of 0),
  and its titles were adjusted.
- `packages/db/src/activity-log-append-only.test.ts` has 4 tests:
  - a fresh DB from 0000 has no FKs on activity_log, is append-only, and its rows outlive a
    deleted company.
  - the cleanup helper does not leak replica mode: on the same backend pid,
    `session_replication_role` is `origin` and plain DELETE raises again.
  - the helper refuses to run outside Vitest.
  - **DB already at 0076**: it has 3 FKs and the company delete is rejected with 23503. After
    `applyPendingMigrations` it has 0 FKs, the rows are kept, it is still append-only, and the
    company delete works.

## 5. Option C — drop the trigger (described only, not implemented)

New migration `0078`: `DROP TRIGGER activity_log_no_update/no_delete ON activity_log; DROP FUNCTION activity_log_block_mutation();`.

- It restores upstream behaviour exactly. No server or test changes are needed, and all 84 go
  green. That is the M83 proof: with the trigger body neutered, 3 suites went 44/44.
- Append-only is then a convention only: no code path updates activity rows, and the only
  deletes are the two cascades.
- An optional middle ground is to keep only `activity_log_no_update`, so UPDATE stays blocked,
  and drop only the DELETE trigger.

## 6. Comparison

| | A: GUC-gated purge | B: detach + strict append-only | C: drop trigger |
|---|---|---|---|
| **Audit-trail guarantee** | UPDATE never. DELETE only with an explicit, greppable, transaction-scoped opt-in. **Deleting a company or agent erases its history.** The opt-in is unprivileged: any SQL client can `SET LOCAL` it, so it stops accidents, not a malicious DB user | Strongest. App code cannot delete or update rows. History survives company/agent/run deletion. The ids dangle, but the insert-time check is kept. A superuser can still bypass it (`session_replication_role`, `DROP TRIGGER`). That is true for every option, and the embedded prod DB user is superuser | None at the DB layer. Application convention only |
| **Data retention / erasure** | A purge is possible through the normal delete path | Rows (including `details` jsonb) for deleted companies stay forever. A right-to-erasure purge needs a DBA-level operation. The table grows | As today upstream |
| **Migration risk on an existing DB** | Lowest. `CREATE OR REPLACE FUNCTION` only: no table lock, no data touched. Rollback means re-running the 0076 body | Low to medium. 3× `ALTER TABLE … DROP CONSTRAINT` take brief ACCESS EXCLUSIVE / SHARE ROW EXCLUSIVE locks, with no table scan. **Effectively one-way**: once a company is deleted, the FKs cannot be re-added without deleting or patching rows. The insert check is not lock-protected the way an FK is (a tiny race with a concurrent parent delete) | Low. DROP TRIGGER/FUNCTION. Reversible |
| **Product code churn** | 6 files, +64/−0 (migration 21, journal 7, helper 27, index 5, services 2+2) | 8 files, +83/−17 (migration 33, journal 7, schema 11, test helper 25, index 1, services 11, replay 12) | 1 migration + journal |
| **Test churn** | 14 test files, +232/−24 (12 cleanup swaps, 1 new server file, 1 new db file) | 14 test files, +244/−27 (same, plus cleanup-removal assertions flipped) | none |
| **Upstream-resync friction** | Low. The service edits are 1-line inserts. Every **new** upstream test that does `db.delete(activityLog)` fails until converted. The migration number 0078 collides with upstream's 0076+ series anyway (M83) | Medium to high. The service edits remove upstream lines (conflicts whenever upstream touches `remove()`). The schema drops `.references()` (upstream drizzle snapshots or migrations re-add or alter them). Upstream tests asserting "activity removed" must be flipped. Same new-test cleanup issue as A | None. Closest to upstream |
| **Semantics change for users** | None (delete works as upstream) | `DELETE company/agent` no longer erases audit history. The replay API gains `includeDetached` | None |

Both A and B: 0 of the 84 still fail (see §7), plus both delete-path tests.

## 7. Verification results

See §7 of the M95 report (`/workspace/yonetim/night2-reports/M95.md`) for exact commands and exit
codes. Summary:

| step | `night2/M95` (baseline) | A `opt-guc-purge` | B `opt-soft-delete` |
|---|---|---|---|
| `pnpm install --frozen-lockfile` | 0 | 0 | 0 |
| `pnpm -r --no-bail typecheck` (after preflight) | (M83: 23/23) | 0 | 0 |
| `pnpm -r --no-bail build` (after preflight) | 0 | 0 | 0 |
| server suite (242 files) passed/failed/skipped | 1560 / **85** / 1 | 1646 / **1** / 1 | 1646 / **1** / 1 |
| of which activity_log failures | **84** | **0** | **0** |
| remaining failure | — | `environment-live-ssh` (no sshd on this box; M83 known) | same |
| db | 18 | 21 (+3 new) | 22 (+4 new) |
| shared / adapter-utils / acpx / codex / opencode | 90 / 56 / 28 / 21 / 10 | same, green | same, green |
| claude / cursor / gemini / pi adapters | 14 / 3 / 3 / 18 | same, green | same, green |
| ui / cli | 734 / 126 | same, green | same, green |
| mcp-server / authoring-smoke / fake-sandbox / news-ingest | 11 / 1 / 4 / 35 | same, green | same, green |

Server totals reconcile: 1560 + 84 (now passing) + 2 (extra delete-path tests on the option
branch) = 1646. There are no new failures on either branch. The migration was also tested on a
fresh DB (from 0000) and on a DB already at 0076 (db package tests above).

## 8. Out-of-scope observations

- `companies.remove` deletes 27 child tables, but the schema has 66 non-cascading FKs to
  `companies.id`. Most of the extra ones are PartyClip governance tables: `patches`, `votes`,
  `citizens`, `pipeline_agents`, `bias_*`, `operator_actions` and so on. So deleting a company
  that has governance rows will still fail with an FK violation, under every option. This
  needs its own item.
- 0076 does not block `TRUNCATE activity_log`, because row triggers don't fire on TRUNCATE. A
  `BEFORE TRUNCATE … FOR EACH STATEMENT` trigger would close that gap under A or B. Not done.
