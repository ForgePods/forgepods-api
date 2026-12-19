import { report } from "../sentry.js";
import { serveMetrics } from "../metrics-server.js";
import { log, errorType } from "../logger.js";
import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { S3Client } from "@aws-sdk/client-s3";
import env from "../config/env.js";
import db from "../config/database/prismaClient.js";
import { storage } from "./storage.js";
import { publisher } from "./publisher.js";
import { runOne } from "./runner.js";
import { maintain } from "./maintenance.js";

if (!env.RABBITMQ_URL || !env.WORKSPACE_S3_BUCKET || !env.AWS_REGION)
    throw new Error("Set RABBITMQ_URL, WORKSPACE_S3_BUCKET and AWS_REGION for the job runner");
const broker = publisher(env.RABBITMQ_URL);
const s3 = new S3Client({
    region: env.AWS_REGION,
    requestHandler: { connectionTimeout: 5000, requestTimeout: 60_000 },
});
const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
pool.on("error", () => log.error("Job database connection closed"));
const effects = { ...storage(s3, env.WORKSPACE_S3_BUCKET), publish: broker.publish };
let stopping = false;
const metrics = serveMetrics(env.METRICS_PORT);
for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
        stopping = true;
    });
let nextMaintenance = 0;
try {
    while (!stopping) {
        try {
            if (Date.now() >= nextMaintenance) {
                nextMaintenance = Date.now() + 60_000;
                await maintain();
            }
            if (!(await runOne(pool, effects))) await sleep(500);
        } catch (error) {
            report(error, "jobs");
            log.warn({ errorType: errorType(error) }, "Job runner will retry");
            await sleep(1000);
        }
    }
} finally {
    metrics?.close();
    await broker.close();
    s3.destroy();
    await pool.end();
    await db.$disconnect();
}
