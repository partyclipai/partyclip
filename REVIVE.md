# REVIVE.md — PartyClip state and how to revive it

Written 2026-11-27 by an automated, local-only audit (night2/M83). Every number below comes from
commands run in a fresh worktree of `night2/M83` on Linux x64 (node v24.22.1, pnpm 9.15.4 via
corepack). No model or API calls were made and nothing was pushed.

## 1. What it is

PartyClip (`partyclipai/partyclip`, public) is a soft fork of **Paperclip**
(`paperclipai/paperclip`), an open-source AI-agent orchestration platform. PartyClip adds a
governance layer for political-party use: a patch pipeline state machine
(`DRAFTING → CRITIQUE → RISK_ASSESS → EXECUTOR → BIAS_MIRROR → AWAITING_SIGNOFF → PUBLISHED`), an
append-only audit log, an agent framework with a live model adapter, Bias Mirror reports, an
operator API and UI, and a news-ingest plugin. The project's own docs put Phase 1 at about 72%.

### Branches

| branch | last commit | vs master (behind/ahead) | vs develop (behind/ahead) | note |
|---|---|---|---|---|
| `master` | f61e256e 2026-05-05 | 0/0 | 80/0 | release branch, still pre-rename (`@paperclipai/*`) |
| **`develop`** | **f6c70ffc 2026-06-06** | **0/80** | — | **the real tip: PRs #3–#7 are merged here** |
| feature/agent-invocation-wiring (L4-A, #7) | 7cb657fb 2026-06-06 | 0/77 | 3/0 | merged |
| feature/content-load-agent-config (L4-E, #6) | 4f205921 2026-06-06 | 0/67 | 13/0 | merged |
| feature/upstream-sync-triage (X-6, #5) | 3831f399 2026-06-05 | 0/52 | 28/0 | merged |
| feature/upstream-ssh-env-sanitization (X-4, #4) | 55d34963 2026-06-05 | 0/45 | 35/0 | merged |
| feature/claude-model-refresh (X-5, #3) | 12c5c868 2026-06-05 | 0/34 | 46/0 | merged |
| plugin/hello-ministry (**PR #2, OPEN**) | 4093d201 2026-05-06 | 0/1 | 80/1 | targets `master`, uses the pre-rename `@paperclipai/*` names |
| claude/review-project-plan-HVdxR (#1) | 2a70c6b5 2026-05-05 | 1/1 | 81/1 | squash-merged as #1 |

Every merged feature branch is fully contained in `develop`. `night2/M83` is based on `develop`.

**PR #2** ("feat(plugins): add ministry-example reference plugin"): open since 2026-05-05,
12 files, +375/−9, GitHub reports it MERGEABLE against `master`. It predates the
`@paperclipai → @partyclipai` rename on `develop`, so it needs a rename pass before it can land
on `develop`. Its manual "install into a running instance" test box is still unticked.

### Upstream relation

- Upstream: `paperclipai/paperclip`. Fork baseline (`UPSTREAM_VERSION`): `685ee84e`
  (2026-05-01). The fork was cut on 2026-05-05.
- Upstream HEAD on 2026-11-27: `dadbc495` (2026-11-26). The fork is **6310 commits behind**
  (6257 first-parent), about 7 months.
- Cherry-picked since the fork: 4 SSH env-leak security fixes (X-4) and a claude model list
  refresh (X-5).
- Upstream has also moved its toolchain: it now requires `node >=24.11.0` (the fork requires
  >=20), and it has vitest 5, vite 8, `turbo.json`, and new `integrations/`, `tools/` and
  `rules/` directories.
- PartyClip-only work: about 80 commits by the PartyClip maintainer on `develop` (plus 3 on
  `master`).
  - The diff vs the baseline is 1262 files, +22.8k/−8.2k. Most of it is the repo-wide rename,
    which makes every future upstream sync conflict-heavy.
  - New code: `server/src/services/{agents,pipelines,bias-mirror,events,projections,scheduler,observability,operator-actions}`,
    `server/src/routes/patches.ts`, `server/src/auth/operator-token.ts`.
  - Also new: `packages/db/src/schema` (16 files) and migrations 0076 and up,
    `packages/shared/src/{types,validators}`, `packages/plugins/news-ingest`, the operator UI
    pages, and `docs/{adr,tasks,strategy}`.

## 2. Toolchain and commands

```sh
export COREPACK_HOME=$HOME/.cache/corepack   # only if /usr/local/share/corepack is not writable
pnpm install --frozen-lockfile               # pnpm 9.15.4 via packageManager
pnpm -r --no-bail typecheck                  # root `pnpm typecheck` = preflight + pnpm -r typecheck
pnpm test:run                                # scripts/run-vitest-stable.mjs: stops at first red block
pnpm build                                   # preflight + pnpm -r build
```

- Install: **ok**, 11.9 s with a warm store. It ran the native postinstalls fine:
  `@embedded-postgres/linux-x64@18.1.0-beta.16` (patched via `patches/`), `sharp@0.34.5`, and
  `esbuild` (0.27.3 and 0.18.20).
- You will see harmless `Failed to create bin … plugin-sdk/dist/dev-cli.js` warnings. They come
  from a bin that only exists after the plugin SDK is built.
- The lockfile is unchanged.
- The DB tests use **embedded Postgres**, which works on this box. No Docker and no external DB
  are needed.

## 3. Per-package baseline (this run)

TC = `typecheck`. Test counts are passed/failed/skipped. "Before" is `develop` as it is; "after"
includes the two test fixes on `night2/M83`.

| package | install | TC | tests before | tests after | build |
|---|---|---|---|---|---|
| @partyclipai/shared | ok | ok | 90/0/0 | same | ok |
| @partyclipai/db | ok | ok | 18/0/0 | same | ok |
| @partyclipai/adapter-utils | ok | ok | 56/0/0 | same | ok |
| adapter-acpx-local | ok | ok | 28/0/0 | same | ok |
| adapter-codex-local | ok | ok | 21/0/0 | same | ok |
| adapter-opencode-local | ok | ok | 10/0/0 | same | ok |
| adapter-claude-local ¹ | ok | ok | 14/0/0 | same | ok |
| adapter-cursor-local ¹ | ok | ok | 3/0/0 | same | ok |
| adapter-gemini-local ¹ | ok | ok | 3/0/0 | same | ok |
| adapter-pi-local ¹ | ok | ok | 18/0/0 | same | ok |
| adapter-openclaw-gateway | ok | ok | (no tests) | — | ok |
| mcp-server ² | ok | ok | 11/0/0 | same | ok |
| plugin-sdk, create-partyclip-plugin, hello-world, file-browser, kitchen-sink | ok | ok | (no tests) | — | ok |
| plugin-authoring-smoke-example ² | ok | ok | 1/0/0 | same | ok |
| plugin-fake-sandbox ² | ok | ok | 4/0/0 | same | ok |
| plugin-news-ingest ³ | ok | ok | 35/0/0 | same | ok |
| @partyclipai/ui | ok | ok | **731/3/0** | 734/0/0 | ok |
| partyclipai (cli) | ok | ok | 126/0/0 | same | ok |
| @partyclipai/server, bulk run (162 files) | ok | ok | **1036/21/1** | 1037/20/1 ⁴ | ok |
| @partyclipai/server, 79 serialized route/authz suites ⁵ | ok | ok | **520/65/0** | same | ok |

¹ These adapters are in the root `vitest.config.ts` projects, but `run-vitest-stable.mjs` never
runs them. They were run separately with `pnpm exec vitest run --project <name>`.<br>
² Run with `pnpm --filter <pkg> test`. These are not part of `pnpm test:run`.<br>
³ This package has no `test` script. It was run with `pnpm exec vitest run` in
`packages/plugins/news-ingest`.<br>
⁴ The forbidden-tokens fix was verified on its own file (4/4). The full bulk run was not
repeated after that fix.<br>
⁵ `pnpm test:run` exits before these suites. They were run one by one with the script's exact
flags (`--pool=forks --poolOptions.forks.isolate=true`), using a continue-on-failure runner.

Typecheck: 23/23 packages ok (51 s). Build: 23/23 packages ok (55 s).

### Red cells: first error and cause

1. **ui, 3 tests in `MarkdownEditor.test.tsx`** (touch-tap mention tests)
   - First error: `AssertionError: expected undefined to be truthy` at `openMentionMenuFor`.
   - Cause: rename leftover. The fixture is now "Partyclip App", but the test still typed
     `@Pap`.
   - **Fixed** in eb4fcdd1.
2. **server, `forbidden-tokens.test.ts` (1 test)**
   - First error: `expected [ 'partyclip', 'paperclip', …(1) ] to deeply equal [ 'partyclip', 'custom-token' ]`.
   - Cause: rename leftover in the tokens-file fixture.
   - **Fixed** in e098d3b5.
3. **server, `environment-live-ssh.test.ts` (1 test)**
   - First error: `Live SSH smoke test could not resolve SSH config from env vars or env-lab fixture`.
   - Cause: the box has no sshd for the env-lab auto-fixture.
   - The repo's own skip switch is `PARTYCLIP_ENV_LIVE_SSH_NO_AUTO_FIXTURE=true`. Set it on
     machines without sshd.
4. **server, 19 bulk + 65 serialized tests in 13 files** (activity-service,
   cleanup-removal-service, heartbeat-local-environment, heartbeat-stale-queue-invalidation,
   plugin-orchestration-apis, routines-service, heartbeat-dependency-scheduling,
   heartbeat-process-recovery, issue-stale-execution-lock-routes, issues-service, routines-e2e,
   user-profile-routes)
   - First error: `PostgresError: activity_log is append-only: DELETE is not permitted`.
     Some tests instead fail with count assertions, because rows are left over after the failed
     cleanup.
   - Cause: PartyClip commit `8bb09781` (migration
     `packages/db/src/migrations/0076_activity_log_append_only.sql`) adds BEFORE UPDATE/DELETE
     triggers that always raise an error. Upstream's test cleanup does `db.delete(activityLog)`
     in 12+ test files, and so does production code: `server/src/services/companies.ts:270`
     (company deletion) and `server/src/services/agents.ts:513` (agent deletion).
   - Proof: with the trigger body temporarily changed to a no-op (not committed),
     activity-service, cleanup-removal-service and heartbeat-process-recovery went 44/44 green.
   - **Not fixed: it needs a design decision** (see Needs Umut). It is also a **real product
     bug**: deleting a company or an agent throws on any DB migrated past 0076.

**Green baseline: not achievable without that decision.** Install, typecheck and build are
green. The unit tests are green everywhere except the server DB suites listed in item 4, plus
the live-SSH test if sshd is missing.

## 4. Skipped (by design)

- e2e (`test:e2e*`, Playwright) and `test:release-smoke`: need browsers.
- `evals:smoke` (promptfoo): needs model API keys.
- `smoke:*`: need Docker/openclaw.
- Docker builds and `docs:dev` (mintlify).
- `test:release-registry`: talks to the npm registry about release state.
- `plugin-orchestration-smoke-example`: not a workspace member, so `--filter` matches nothing.
- The live model adapter tests inject a fake `fetchImpl`. No Anthropic call is made, and none
  was made in this run.

## 5. Env vars (names only)

- Server: `DATABASE_URL` (optional; embedded PG is used otherwise), `BETTER_AUTH_SECRET`,
  `PORT`, `SERVE_UI`, `HOST`, `NODE_ENV`.
- `PARTYCLIP_*` settings:
  - Deployment: `PARTYCLIP_HOME`, `PARTYCLIP_INSTANCE_ID`, `PARTYCLIP_CONFIG`,
    `PARTYCLIP_DEPLOYMENT_MODE`, `PARTYCLIP_DEPLOYMENT_EXPOSURE`, `PARTYCLIP_PUBLIC_URL`,
    `PARTYCLIP_MIGRATION_AUTO_APPLY`.
  - Auth: `PARTYCLIP_AUTH_*`.
  - Storage and secrets: `PARTYCLIP_STORAGE_*`, `PARTYCLIP_SECRETS_*`.
  - Telemetry and feedback: `PARTYCLIP_TELEMETRY_BACKEND_*`,
    `PARTYCLIP_FEEDBACK_EXPORT_BACKEND_*`.
  - Backups: `PARTYCLIP_DB_BACKUP_*`.
- `HEARTBEAT_SCHEDULER_ENABLED`.
- PartyClip layer: `ANTHROPIC_API_KEY` (live model adapter; without it the fake adapter is
  used), `PARTYCLIP_OPERATOR_TOKEN`, `PARTYCLIP_OPERATOR_ID` (operator API auth).
- Tests: `PARTYCLIP_EMBEDDED_POSTGRES_PORT` (default 54329),
  `PARTYCLIP_ENV_LIVE_SSH_NO_AUTO_FIXTURE`, `PARTYCLIP_ENV_LIVE_SSH_{HOST,USERNAME,REMOTE_WORKSPACE_PATH}`.

## 6. Where L4-A left off

L4-A (live agent runner plus a provider-agnostic live model adapter, wired into the pipeline
executor, ADR-006) was merged on 2026-06-06. After that, code stopped. The board
(`docs/tasks/README.md`) shows the next work in order:

- **L4-B, cost production (todo, next).** Persist per-stage `costEvents` and a per-patch cost
  roll-up. `costService.createEvent` exists, but nothing in the pipeline calls it yet.
- **L4-C, observability aggregates (todo; needs L4-B).**
- **L4-D, end-to-end pipeline test, canned issue → PUBLISHED (todo; needs L4-A and L4-B).** This
  is the Phase 1 exit test.
- **X-1** (CI timeouts for adapter-utils SSH tests) and **X-2** (`paperclip_required` enum): todo.
- **X-3**, the reference content pack: blocked, because the work lives in a separate
  `partyclip-content` repo.
- **X-7**, adapter sandbox hardening: deferred to Phase 2.

Phase 1 definition of done is in `docs/strategy/delivery-plan.md`. Add to that list: **decide
and fix the activity_log append-only vs. deletion conflict.** L4-D's audit-log replay will hit
it.

## 7. Dependency audit (`pnpm audit`, 2026-11-27)

| scope | critical | high | moderate | low |
|---|---|---|---|---|
| all | 8 | 88 | 132 | 32 |
| prod | 6 | 74 | 112 | 29 |

Top 10 prod advisories by reachability (direct dependency of server, cli or mcp-server). The
last column is the version in upstream's current lockfile:

| # | package (ours) | severity | advisory | fixed in | upstream HEAD |
|---|---|---|---|---|---|
| 1 | better-auth 1.4.18 (server) | critical ×2, high ×9 | GHSA-pw9m-5jxm-xr6h, GHSA-965c-763c-88jm, … (OAuth/account takeover) | ≥1.7.7 (≥1.6.22 for most) | **1.7.16 (fixed)** |
| 2 | proxy-addr 2.0.7 (via express 5.2.1) | critical | GHSA-jqcg-44mw-7w3h (IP spoofing) | ≥2.0.8 | 2.0.7 (**not fixed upstream either**) |
| 3 | drizzle-orm 0.38.4 (cli) | high | GHSA-gpj5-g38j-94v9 (SQL injection) | ≥0.45.2 | **0.45.2 (fixed)** |
| 4 | multer 2.1.1 (server) | high ×4 | GHSA-72gw…, GHSA-wc9g…, GHSA-535w…, GHSA-q7qp… (DoS) | ≥2.5.0 | 2.4.0 (partly fixed) |
| 5 | @modelcontextprotocol/sdk 1.29.0 (mcp-server) | high ×4 | GHSA-6qxp…, GHSA-22jm…, GHSA-46jr…, GHSA-f897… | ≥1.32.0 | 1.31.0 (partly fixed) |
| 6 | sharp 0.34.5 (server) | high ×3 | GHSA-f88m…, GHSA-rgj7…, GHSA-wq5f… (libvips/libheif/librsvg) | ≥0.35.5 | 0.35.4 (partly fixed) |
| 7 | ws 8.19.0 (openclaw-gateway) | high | GHSA-96hv-2xvq-fx4p (DoS) | ≥8.21.0 | **8.22.0 (fixed)** |
| 8 | zod 3.25.76 / 4.3.6 | high | GHSA-mrhx-c7xc-m3w5 (memory exhaustion) | ≥4.6.6 | 4.6.7 present (3.x is still there) |
| 9 | fast-uri 3.1.0 (via ajv) | high ×2 | GHSA-v2hh…, GHSA-7p8r… | ≥3.1.5 | 3.1.2 (not fixed) |
| 10 | vitest 3.2.4 / tinypool 1.1.1 (pulled in as a better-auth dependency) | critical ×3 | GHSA-5xrq…, GHSA-5gmw…, GHSA-85c8… | vitest ≥3.2.6 | vitest 5.0.3 (fixed) |

Others with many hits: undici 7.24.4 (10; upstream 7.30.0), react-router 7.13.0 (6; upstream
7.18.4), vite, nanoid, kysely, js-yaml, hono.

Nothing was bumped. A fork that wants to stay mergeable should take these through an upstream
sync, not through local bumps. better-auth is the urgent one if this is ever deployed with auth.

## 8. Secret scan

- Scanned: all 80+ PartyClip-only commits on every remote branch (`git rev-list --all --not 685ee84e`).
- Patterns: Anthropic/OpenAI `sk-`, AWS `AKIA`, GitHub `ghp_`/`github_pat_`/`gh[ousr]_`, Google
  `AIza`, Slack `xox`, PEM private keys, JWTs, and Postgres URLs with passwords.
- Result: **no key-shaped secrets.**
  - The Postgres URL hits are all local dev defaults (`partyclip@127.0.0.1/localhost/db`, the
    `${RDS_ENDPOINT}` template) or test fixtures on `db.example.com`.
  - Tracked `.env*` files are only `.env.example` and `docker/.env.aws.example`, both with
    placeholder values.

## 9. Decision options

1. **Resync with upstream (big: about 1–2 weeks of focused work).**
   - 6310 commits, a repo-wide rename on our side, and an upstream toolchain move to node 24.11,
     vitest 5 and vite 8.
   - Realistic path: rebase the PartyClip layer (services, schema, migrations, operator UI,
     plugin) onto current upstream as a fresh fork, instead of merging.
   - Migration numbers collide: upstream already has its own `0076_*`–`0078_*` and later
     migrations, so PartyClip's 0076+ must be renumbered and re-generated.
   - This also fixes most of the audit findings.
   - First, decide the activity_log trigger question, because upstream's cleanup paths and tests
     delete from `activity_log`.
2. **Freeze as-is (small: about 0.5–1 day).**
   - Fix the activity_log conflict: pick option A or B under Needs Umut. Both are implemented on M95 `-opt-*` branches.
   - Merge `night2/M83`'s two test fixes.
   - Rename-rebase and close or merge PR #2, then tag `develop`.
   - Leaves 6 critical and 74 high prod advisories, so it is not deployable on the public
     internet without at least the better-auth bump.
3. **Archive (tiny: under 1 h).**
   - Add a README banner ("parked 2026-06; based on paperclip@685ee84e"), close PR #2 with a note,
     and archive the GitHub repo.
   - The code stays readable for a future fresh fork.

## 10. Needs Umut

- **The activity_log append-only trigger (migration 0076, commit `8bb09781`) breaks company and
  agent deletion** (`companies.ts:270`, `agents.ts:513`) and 84 DB tests in 12 files (2 from the
  product delete paths, 82 from test cleanup). **M95 implemented and tested A and B** on local
  branches. Full write-up: `docs/review/M95-activity-log-options.md`. Pick one:
  - **A** (`night2/M95-opt-guc-purge`): migration 0078 lets DELETE through only after
    `set_config('partyclip.activity_log_purge','on', true)` in the same transaction. UPDATE is
    always blocked. The two delete services and test cleanup opt in via `purgeActivityLog()` /
    `allowActivityLogPurgeInTransaction()`. Smallest and lowest-risk migration, but deleting a
    company or agent erases its history.
  - **B** (`night2/M95-opt-soft-delete`): migration 0078 drops activity_log's 3 FKs, and an
    insert-time check trigger replaces them. The table stays strictly append-only, and
    company/agent deletion keeps their audit rows ("detach" instead of a `deleted_at` column,
    which needs far less migration and read-path work). Test cleanup uses a Vitest-only
    `clearActivityLogForTests()` (`SET LOCAL session_replication_role = replica`). Strongest
    audit trail; one-way migration; more upstream-resync friction.
  - **C** (doc only): drop the trigger. Zero churn, no DB-level guarantee.
  - Both A and B take the 84 to 0 with no new failures. M95 report:
    `/workspace/yonetim/night2-reports/M95.md`.
  - Separate issue under every option: `companies.remove` does not clear the PartyClip
    governance tables (66 non-cascading FKs to `companies.id`).
- **PR #2:** close it, or rename-rebase it onto `develop`. It is based on pre-rename `master`.
- **Revive, freeze or archive** (section 9).
- **better-auth 1.4.18 has 2 critical and 9 high advisories.** Bump it before any public
  deployment, even in freeze mode.
