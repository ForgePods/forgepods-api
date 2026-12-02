# ForgePods API agent context

Read `README.md` for commands, environment setup, all browser routes, rate limits, and API integration-test instructions. This repo is one of three application repos in the ForgePods parent folder. Check `git status -sb` before editing.

## Architecture

Express 5 + TypeScript + Prisma/PostgreSQL. Code is grouped by feature under `src/modules` with route/controller/service/repository separation where useful. `src/app.ts` wires middleware and routes. `src/http/common.ts` owns shared auth, origin checks, request limits, errors, and rate-window storage. `src/modules/access` contains the gateway/access-ticket logic. `src/jobs` contains the durable job runner, RabbitMQ publisher, S3 operations, and idle maintenance.

PostgreSQL stores account/session data, templates, Forges, workspace desired/actual status, access tickets, rate windows, and durable jobs. State changes and their jobs must be committed together. RabbitMQ publication is retried by the job runner. Keep ownership filters in every Forge/workspace operation. Keep client-visible responses free of credentials, password hashes, S3 internals, and worker implementation fields.

## Main route map

- `/auth`: register, login, current user, logout.
- `/templates`: authenticated active template catalog.
- `/forges`: create/list/read/rename/delete; workspace status/start/stop; editor/preview access handoff.
- `/health`, `/ready`: process liveness and DB readiness.

The API README is authoritative for exact payloads and status behavior. The Next.js frontend calls these routes through same-origin rewrites.

## Security and operation notes

- Sessions use signed HTTP-only cookies and persisted revocation. Mutating browser requests are origin checked. Keep dashboard and workspace hosts separate.
- Editor and preview requests pass through a session-scoped gateway. Do not expose workspace services directly or forward dashboard credentials into student applications.
- Per-account limits use PostgreSQL `AuthWindow`, so API replicas share budgets. Existing limits are documented in README. Upstream volumetric protection remains deployment work.
- S3 credentials belong only to the API job runner/storage helpers with prefix-scoped permissions. The API process itself does not require S3 access.
- `TRUST_PROXY_HOPS` must reflect the actual trusted proxy chain or client IP limits may be wrong.

## Development and verification

Use Node 24+ and the pinned pnpm version. `pnpm build` builds Prisma client and TypeScript. `pnpm test` requires `TEST_DATABASE_URL` pointing to a dedicated, migrated test database. Optional tests use `TEST_RABBITMQ_URL`, `TEST_S3_ENDPOINT`, and `TEST_ORCHESTRATOR_DIR`. Lifecycle tests mutate test infrastructure. Do not point them at production or a database containing user data.

The local Kubernetes smoke test verified editor access, preview, and exact file contents after saving, stopping, and reopening with emulated S3. Verify AWS permissions and production ingress isolation separately.
