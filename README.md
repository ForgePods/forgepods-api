# ForgePods API

The dashboard and API share an origin. The API stores project and workspace state in PostgreSQL. A separate job runner prepares template files in S3, publishes workspace commands to RabbitMQ and completes project deletions. The orchestrator starts and stops editors.

## Run

Use Node 24 or later and the pnpm version in package.json. Copy .example.env to .env and supply the database URL, API port, environment and a random session secret of at least 32 characters. Use the same secret across API replicas. APP_ORIGIN is the exact browser origin including its port. Production requires HTTPS. Set TRUST_PROXY_HOPS only when all client paths go through that many trusted reverse proxies.

```sh
pnpm install --frozen-lockfile
pnpm exec prisma migrate deploy
pnpm build
pnpm start
```

Run `pnpm mail` for both verification and password resets. Set AWS_REGION and RECOVERY_EMAIL_FROM on the API and mail worker, use an SES-authorized sender, and keep APP_ORIGIN, DATABASE_URL and SESSION_SECRET identical on both. The links last 20 minutes. The mail worker needs SES send permission. Login is blocked until verification. Existing accounts must request a link after the migration. A completed password reset also verifies the inbox.

Run `pnpm jobs` in a second process with the same database, the broker URL, AWS region, workspace bucket and AWS role. Run the orchestrator against the same database, broker, bucket and workspace domain. The API does not need S3 credentials. Give the job runner read access to approved template prefixes and copy, list, delete and delete-version access to the managed project prefix. When using customer-managed encryption keys, grant the corresponding key permissions. S3 Object Lock or a bucket policy that prevents deletion keeps a deleting Forge queued until the storage restriction is resolved.

Build the student editor image from the API repository root with `docker build -t forgepods-workspace-node:1 workspace-image`. For cluster deployment, publish the image for your nodes' architecture to a registry they can pull from and use its digest in NODE_WORKSPACE_IMAGE. The image runs code-server as UID/GID 1000 behind the authenticated gateway. The orchestrator mounts the project volume at /workspace. Its storage containers restore the project from S3 on first start, sync eligible files after each ten-second pause by default, and handle the final upload on Stop.

Run `pnpm seed` once with NODE_WORKSPACE_IMAGE set to your trusted Node.js code-server image. It writes the Node starter under templates/node-web/v1 and upserts the catalog entry. The image must run code-server on 0.0.0.0:8080 behind the gateway, use /workspace as its project directory, and include Node and npm. The student runs `npm start` in the terminal for a preview on port 3000. Use versioned, immutable template prefixes for new seed versions.

## Browser API

All Forge and template requests require the login cookie. Requests with a browser Origin must come from APP_ORIGIN when changing state. The routes below are relative to the dashboard origin.

| Method and path | Request and response |
| --- | --- |
| POST /auth/register | JSON username, email and password. Returns 201 with the public user. |
| POST /auth/verify-email | POST the token from the email fragment. Returns 204 once. |
| POST /auth/resend-verification | JSON email. Returns 202 without disclosing membership. Wait two minutes between requests. |
| POST /auth/login | JSON email and password. Returns 403 with VERIFY_EMAIL for an unverified account with a valid password. Sets the HTTP-only session cookie and returns 204. |
| PATCH /auth/me | Update your username or player outfit (scout, pilot, botanist, mechanic). Returns the public player profile. |
| GET /auth/me | Returns the current user or 401. |
| POST /auth/logout | Revokes the current session and clears the cookie. Returns 204. |
| GET /templates | Returns active templates in the templates array. Each API process shares one catalog query across concurrent requests and caches successful results for 30 seconds. |
| POST /forges | Send JSON name, templateId and optional theme (ember, tide, moss, lunar, frost, bloom, dune, arcade, storm or archive; defaults to ember) plus an Idempotency-Key header (1–128 letters, numbers, underscores or hyphens). Returns 201 and the Forge, initially creating. Retrying the same request returns 200 and the same Forge. Reusing the key with different input returns 409. Keys are retained for the lifetime of the Forge. |
| GET /forges | Returns forges and nextCursor. The first page also includes the same user as GET /auth/me. Optional limit is 1–100, default 25. Pass nextCursor as cursor to fetch the next page. |
| GET /forges/:id | Returns the owner’s Forge, template and workspace summary. An unknown or unowned ID returns 404. |
| PATCH /forges/:id | JSON name. Returns the renamed Forge. Its ID and slug remain stable. |
| DELETE /forges/:id | Returns 202 with deleting. Poll the detail route until it returns 404. File removal and row removal continue after the browser closes. |
| POST /forges/:id/workspace/start | Returns the workspace view and 202 while starting or 200 when ready. A pending Stop returns 409, a per-user limit returns 429, and full cluster admission returns 503. |
| POST /forges/:id/workspace/stop | Returns the workspace view and 202 while stopping or 200 when stopped. |
| GET /forges/:id/workspace | Returns desiredState, status, lastStartedAt, lastStoppedAt, editorUrl and previewUrl. Links appear only when the active workspace is ready. Poll during transitions. |
| GET /forges/:id/workspace/access/editor or /preview | Navigate the browser to the returned link. It exchanges a single-use ticket for a host-only, workspace-scoped secure cookie. |
| GET /health and /ready | Liveness and database readiness. Readiness returns 503 when its schema check fails. |

Each Forge has its own S3 prefix at code/&lt;forge-id&gt;/. Create, Start, Stop and Delete persist background work in the same transaction as the requested change. The publisher waits for RabbitMQ confirmation and retries unrouted messages. The worker checks the latest desired state on each delivery. Multiple job-runner replicas can claim different Forges. S3 preparation finishes before a Forge becomes active. A failed preparation retries with capped backoff and shows error after repeated failures. Deletion waits for the worker’s stopped acknowledgement, removes S3 versions and delete markers, then removes the database rows.

## Editor and preview routing

Both external workspace hostnames must reach the API gateway over TLS. The editor uses &lt;forge-id&gt;.&lt;workspace-domain&gt; and the preview uses preview-&lt;forge-id&gt;.&lt;workspace-domain&gt;. Configure wildcard DNS and a certificate for the workspace domain. The API and orchestrator must agree on WORKSPACE_BASE_DOMAIN and KUBERNETES_NAMESPACE. Set the orchestrator's WORKSPACE_TLS_SECRET_NAME when terminating TLS at the ingress. Keep the dashboard outside the workspace wildcard. A separate registrable domain for student content also isolates site-level browser behavior.

The orchestrator Ingress forwards these hosts to the forgepods-api Service in the workspace namespace. Apply k8s/service.yaml with API pods labeled app=forgepods-api and listening on port 3001, or adjust its target port. Route the dashboard's API paths to the same service. Enable WebSocket upgrades at the edge. The gateway checks ownership, workspace state, session expiry and audience, then forwards to the named workspace Service on port 8080 or 3000. Preview applications receive no ForgePods credentials. The V1 proxy suppresses upstream cookies, so preview applications that require their own cookie-based login need further support. A ready editor can still return 502 on Preview until the student's web server starts.

Apply the orchestrator's k8s/workspace-network.yaml with a network-policy-enforcing CNI before exposing workspaces. It limits incoming editor and preview traffic to API pods and allows public HTTP(S) plus cluster DNS for workspace egress. Adapt the DNS selector and egress policy for your cluster's private AWS endpoints, NodeLocal DNS or custom address ranges. Use a default StorageClass. On EKS the editor exclusion annotation targets IRSA's web identity webhook. Check in the live pod that only the storage helpers receive AWS credentials and that editor code cannot reach node metadata or other workspace services. [AWS IRSA webhook configuration](https://github.com/aws/amazon-eks-pod-identity-webhook)

## Operating limits and verification

USER_FORGE_LIMIT defaults to 100 saved projects, USER_WORKSPACE_LIMIT to 2 concurrent editors per student and TOTAL_WORKSPACE_LIMIT to 100 across the installation. Starting and stopping editors reserve capacity. Tune the global limit against measured cluster capacity. DB_POOL_SIZE defaults to 10 connections per process. Each job runner also uses one dedicated claim connection. Budget the sum across all replicas. Login and registration share database-backed time windows with a default limit of 120 requests per IP per minute and 10 per email per minute.

Signed-in students have independent one-minute budgets shared across API replicas. READ_LIMIT defaults to 360 dashboard reads per account, including status polling. ACTION_LIMIT defaults to 30 requests each for three separate groups: Forge edits (create, rename and delete), workspace Start, and workspace Stop. Stop stays available when a student exhausts the Start budget. ACCESS_LIMIT allows 60 dashboard launches per minute. WS_CONNECT_LIMIT allows 120 new authenticated WebSocket connections per minute per account for each of editor and preview. Workspace files, HTTP assets, existing socket traffic, and session rechecks do not spend these budgets. A rate-limited response carries HTTP 429 and Retry-After in seconds. Have polling clients wait that long before retrying.

These application limits use PostgreSQL. Plan upstream flood protection at the public ingress before launch and validate its thresholds against classroom traffic and editor asset loading.

IDLE_MINUTES defaults to 60. The gateway records HTTP requests and client WebSocket traffic, throttling timestamp writes to once per minute per workspace. Client background traffic may keep a workspace active. The job runner requests the usual upload-preserving Stop for idle editors. A workspace session expires after at most an hour and can be reopened from the dashboard. Logout revokes derived access, including open WebSockets at their next minute check. Production uses a host-prefixed dashboard cookie, so users of a previous deployment sign in once after upgrading.

Set TEST_DATABASE_URL to a dedicated, empty, migrated test database for the API tests. Run `pnpm build` then `pnpm test`. Set TEST_RABBITMQ_URL to a dedicated localhost broker and TEST_S3_ENDPOINT to a localhost S3 emulator to include the transport tests. The lifecycle tests execute pending jobs and idle maintenance in the test database. Give integration tests their own database and broker. Set TEST_ORCHESTRATOR_DIR to the built orchestrator repository to include the cross-repository lifecycle test. It starts the API, job runner and worker against a simulated Kubernetes API and exercises 1,000 dashboard reads at concurrency 20. Run the orchestrator regression tests separately. Live verification still includes opening the editor, saving exact bytes, immediately stopping, reopening, and checking those bytes, plus preview and owner isolation through the real ingress.

During an upgrade, the migration creates missing workspace records and schedules unfinished deletion. For an older Forge still marked creating, a previously started workspace or existing S3 content is preserved. Empty projects resume normal starter preparation.

## Admin dashboard

Apply migration 20261220000000_admin with `pnpm exec prisma migrate deploy` before rolling out the API. All accounts start without admin privileges. Finish updating all API replicas before using the controls. Older binaries do not enforce suspension.

### Granting and removing access

From a trusted API operator shell, verify the intended account independently. Look up its UUID and verified email in the target database. Check the environment before running either command. Use the built API with its normal runtime environment.

```sh
node dist/modules/admin/role.js grant USER_UUID VERIFIED_EMAIL
node dist/modules/admin/role.js revoke USER_UUID VERIFIED_EMAIL
```

Each change invalidates existing sessions. Sign in again and open `/admin` or use the Records office link. There is no web route for granting roles. Admins cannot suspend themselves or another admin. Revoke the target role first if suspension is necessary.

### Operations

The existing /auth ingress handles /auth/admin. Authenticated admins use GET /overview, POST /users (exact username or email in the JSON body), GET /workspaces (optional owner UUID and all, active or failed filter), POST /users/:id/suspension (boolean suspended) and POST /workspaces/:id/stop (empty JSON object) under that prefix. Lists return 25 records and a next cursor for after. Preserve the dashboard Origin header on POST. Reads and writes use separate admin request budgets. The API logs actor and target IDs for changes.

Suspension blocks sign-in, invalidates sessions and requests a safe stop for running workspaces. Existing WebSockets are rechecked within 60 seconds. The job runner and orchestrator must be healthy for shutdown and saving to finish. Reactivation permits a fresh login and leaves workspaces stopped. A standalone stop allows the owner to start again. Use suspension for ongoing abuse. Diagnose failures using the Forge ID in operator logs. The dashboard does not expose raw worker errors or project contents.
