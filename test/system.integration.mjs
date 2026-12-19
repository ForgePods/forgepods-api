import { verificationToken } from "./verify.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import {
    S3Client,
    CreateBucketCommand,
    GetObjectCommand,
    ListObjectsV2Command,
    DeleteObjectsCommand,
    DeleteBucketCommand,
} from "@aws-sdk/client-s3";
import db from "../dist/config/database/prismaClient.js";

test(
    "API, job runner and orchestrator complete one Forge lifecycle",
    { skip: !process.env.TEST_ORCHESTRATOR_DIR, timeout: 90_000 },
    async (t) => {
        assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL);
        assert.equal(await db.forge.count(), 0, "Use an isolated empty test database");
        assert.equal(
            await db.template.count({ where: { slug: "node-web" } }),
            0,
            "Use a fresh catalog for this seed test",
        );
        const endpoint = process.env.TEST_S3_ENDPOINT,
            broker = process.env.TEST_RABBITMQ_URL;
        for (const url of [endpoint, broker])
            assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
        const workerDir = resolve(process.env.TEST_ORCHESTRATOR_DIR);
        const { fakeCluster } = await import(join(workerDir, "test/fake-cluster.mjs"));
        const cluster = fakeCluster();
        cluster.server.listen(0, "127.0.0.1");
        await once(cluster.server, "listening");
        const Bucket = "forge-system-" + randomUUID();
        const s3 = new S3Client({
            region: "us-east-1",
            endpoint,
            forcePathStyle: true,
            credentials: { accessKeyId: "testing", secretAccessKey: "testing" },
        });
        await s3.send(new CreateBucketCommand({ Bucket }));
        const folder = await mkdtemp(join(tmpdir(), "forgepods-api-test-"));
        const kubeconfig = join(folder, "config");
        const account = {
            username: "u" + randomUUID().slice(0, 8),
            email: randomUUID() + "@example.test",
            password: randomUUID(),
        };
        const children = [];
        const env = {
            ...process.env,
            NODE_ENV: "development",
            PORT: "28431",
            // This throughput check deliberately sends 1,000 reads from one account.
            READ_LIMIT: "2000",
            HEALTH_PORT: "28432",
            APP_ORIGIN: "http://127.0.0.1:28431",
            KUBECONFIG: kubeconfig,
            WORKSPACE_S3_BUCKET: Bucket,
            RABBITMQ_URL: broker,
            AWS_ENDPOINT_URL_S3: endpoint,
            AWS_REGION: "us-east-1",
            AWS_ACCESS_KEY_ID: "testing",
            AWS_SECRET_ACCESS_KEY: "testing",
            NODE_WORKSPACE_IMAGE: "test-node",
            WORKSPACE_BASE_DOMAIN: "workspaces.example.test",
            RECONCILIATION_INTERVAL_SECONDS: "2",
        };
        let logs = "";
        function child(script, cwd) {
            const p = spawn(process.execPath, [script], { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
            children.push(p);
            for (const out of [p.stdout, p.stderr])
                out.on("data", (chunk) => {
                    logs = (logs + chunk).slice(-8000);
                });
            return p;
        }
        t.after(async () => {
            await Promise.all(
                children.map(async (p) => {
                    if (p.exitCode !== null || p.signalCode !== null) return;
                    const closed = once(p, "exit");
                    p.kill("SIGTERM");
                    const timer = setTimeout(() => p.kill("SIGKILL"), 8000);
                    try {
                        await closed;
                    } finally {
                        clearTimeout(timer);
                    }
                }),
            );
            cluster.server.close();
            await db.user.deleteMany({ where: { email: account.email } });
            await db.template.deleteMany({ where: { slug: "node-web" } });
            await db.$disconnect();
            const files = await s3.send(new ListObjectsV2Command({ Bucket }));
            if (files.Contents?.length)
                await s3.send(
                    new DeleteObjectsCommand({
                        Bucket,
                        Delete: { Objects: files.Contents.map(({ Key }) => ({ Key })) },
                    }),
                );
            await s3.send(new DeleteBucketCommand({ Bucket }));
            s3.destroy();
            await rm(folder, { recursive: true, force: true });
        });
        await writeFile(
            kubeconfig,
            JSON.stringify({
                apiVersion: "v1",
                kind: "Config",
                "current-context": "test",
                clusters: [
                    {
                        name: "test",
                        cluster: { "insecure-skip-tls-verify": true, server: "http://127.0.0.1:" + cluster.server.address().port },
                    },
                ],
                contexts: [{ name: "test", context: { cluster: "test", user: "test" } }],
                users: [{ name: "test", user: {} }],
            }),
        );
        const seed = child("dist/modules/templates/seed.js", process.cwd());
        assert.equal((await once(seed, "exit"))[0], 0, logs);
        child("dist/index.js", workerDir);
        child("dist/jobs/main.js", process.cwd());
        child("dist/index.js", process.cwd());
        async function until(check, label) {
            const end = Date.now() + 25000;
            while (Date.now() < end) {
                if (await check()) return;
                await sleep(150);
            }
            assert.fail(label + " timed out\n" + logs);
        }
        await until(
            () =>
                fetch(env.APP_ORIGIN + "/ready")
                    .then((r) => r.ok)
                    .catch(() => false),
            "API ready",
        );
        let cookie = "";
        function call(path, method = "GET", body, headers = {}) {
            return fetch(env.APP_ORIGIN + path, {
                method,
                headers: { "content-type": "application/json", cookie, ...headers },
                ...(body && { body: JSON.stringify(body) }),
            });
        }
        assert.equal((await call("/auth/register", "POST", account)).status, 201);
        const token = await verificationToken(account.email);
        assert.equal((await call("/auth/verify-email", "POST", { token })).status, 204);
        cookie = (await call("/auth/login", "POST", account)).headers.get("set-cookie").split(";")[0];
        const { templates } = await (await call("/templates")).json();
        const { forge } = await (
            await call(
                "/forges",
                "POST",
                { name: "System test", templateId: templates.find((x) => x.slug === "node-web").id },
                { "Idempotency-Key": randomUUID() },
            )
        ).json();
        const url = "/forges/" + forge.id;
        await until(async () => (await (await call(url)).json()).forge.status === "active", "starter copied");
        const source = await s3.send(new GetObjectCommand({ Bucket, Key: "code/" + forge.id + "/index.js" }));
        assert.match(await source.Body.transformToString(), /Hello from ForgePods/);
        assert.equal((await call(url + "/workspace/start", "POST")).status, 202);
        await until(
            async () => (await (await call(url + "/workspace")).json()).status === "ready",
            "workspace ready",
        );
        const ingress = cluster.objects.get("ingresses/workspace-" + forge.id);
        assert.equal(ingress.spec.rules.length, 2);
        assert.ok(
            ingress.spec.rules.every((rule) => rule.http.paths[0].backend.service.name === "forgepods-api"),
        );
        const timings = [];
        await Promise.all(
            Array.from({ length: 20 }, async () => {
                for (let i = 0; i < 50; i++) {
                    const start = performance.now();
                    const r = await call("/forges");
                    assert.equal(r.status, 200);
                    await r.arrayBuffer();
                    timings.push(performance.now() - start);
                }
            }),
        );
        timings.sort((a, b) => a - b);
        t.diagnostic("1,000 dashboard reads at concurrency 20, p95 " + Math.round(timings[949]) + " ms");
        assert.equal((await call(url + "/workspace/stop", "POST")).status, 202);
        await until(
            async () => (await (await call(url + "/workspace")).json()).status === "stopped",
            "workspace stopped",
        );
        assert.equal((await call(url, "DELETE")).status, 202);
        await until(async () => (await call(url)).status === 404, "deletion complete");
        const objects = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: "code/" + forge.id + "/" }));
        assert.equal(objects.Contents?.length ?? 0, 0);
    },
);
