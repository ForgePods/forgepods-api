import { report } from "../sentry.js";
import { log, errorType } from "../logger.js";
import { Counter } from "@prometheus-io/client";
import type { Pool, PoolClient } from "pg";

const retries = new Counter({
    name: "forgepods_job_retries_total",
    help: "Failed job attempts scheduled for retry",
});

type Job = { id: string; forge_id: string; kind: string; attempts: number };
export type Effects = {
    hasFiles(id: string): Promise<boolean>;
    prepare(id: string, prefix: string): Promise<void>;
    purge(id: string): Promise<void>;
    publish(kind: string, workspace: string, jobId: string): Promise<void>;
};

async function claim(client: PoolClient) {
    await client.query("BEGIN");
    // A short claim transaction and a session lock allow other replicas to work on different Forges during S3 IO.
    const result = await client.query<Job>(`SELECT id,forge_id,kind,attempts FROM "ForgeJob"
        WHERE available_at<=now() ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    const job = result.rows[0];
    if (job) {
        const lock = await client.query(
            "SELECT pg_try_advisory_lock(hashtextextended($1, 421)) AS acquired",
            [job.forge_id],
        );
        await client.query(
            `UPDATE "ForgeJob" SET available_at=now()+($2 * interval '1 second') WHERE id=$1`,
            [job.id, lock.rows[0].acquired ? 30 : 1],
        );
        await client.query("COMMIT");
        return lock.rows[0].acquired ? job : undefined;
    }
    await client.query("COMMIT");
}
async function processJob(client: PoolClient, job: Job, effects: Effects) {
    const {
        rows: [forge],
    } = await client.query(
        `SELECT f.status,w.status AS runtime,w.id AS workspace,t.s3_prefix
        FROM "Forge" f JOIN "Template" t ON t.id=f.template_id LEFT JOIN "Workspace" w ON w.forge_id=f.id WHERE f.id=$1`,
        [job.forge_id],
    );
    if (!forge) return;
    if (job.kind === "adopt") {
        if (forge.status === "creating") {
            if (!(await effects.hasFiles(job.forge_id))) {
                // Persist this decision before copying anything, so partial copies resume as normal preparation.
                await client.query(`UPDATE "ForgeJob" SET kind='prepare', available_at=now() WHERE id=$1`, [job.id]);
                return;
            }
            await client.query(`UPDATE "Forge" SET status='active',updated_at=now() WHERE id=$1 AND status='creating'`, [job.forge_id]);
        }
    } else if (job.kind === "prepare") {
        if (forge.status === "creating" || forge.status === "error") {
            await effects.prepare(job.forge_id, forge.s3_prefix);
            await client.query(
                `UPDATE "Forge" SET status='active',updated_at=now() WHERE id=$1 AND status IN ('creating','error')`,
                [job.forge_id],
            );
        }
    } else if (job.kind === "purge") {
        if (forge.status !== "deleting") throw new Error("Invalid purge state");
        // Serialize final deletion with the orchestrator, including a redelivered command already in progress.
        const lock = await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired", [
            forge.workspace,
        ]);
        const acknowledged =
            lock.rows[0].acquired &&
            (
                await client.query(
                    `SELECT 1 FROM "Workspace" WHERE id=$1 AND status='stopped' AND desired_state='stopped'`,
                    [forge.workspace],
                )
            ).rowCount;
        if (!acknowledged) {
            await client.query(`UPDATE "ForgeJob" SET available_at=now()+interval '2 seconds' WHERE id=$1`, [
                job.id,
            ]);
            return;
        }
        await effects.purge(job.forge_id);
        await client.query(`DELETE FROM "Forge" WHERE id=$1 AND status='deleting'`, [job.forge_id]);
        return;
    } else if (["START_WORKSPACE", "STOP_WORKSPACE", "DELETE_WORKSPACE"].includes(job.kind)) {
        await effects.publish(job.kind, forge.workspace, job.id);
        log.info({
            jobId: job.id, forgeId: job.forge_id,
            workspaceId: forge.workspace, kind: job.kind,
        }, "Command published");
    } else throw new Error("Unknown Forge job type");
    await client.query('DELETE FROM "ForgeJob" WHERE id=$1', [job.id]);
}
export async function runOne(pool: Pool, effects: Effects) {
    const client = await pool.connect();
    let destroy = false;
    try {
        const job = await claim(client);
        if (!job) return false;
        try {
            await processJob(client, job, effects);
        } catch (error) {
            if (job.attempts === 2) report(error, "jobs"); // Once, on the third failure.
            retries.inc();
            log.warn({
                jobId: job.id, forgeId: job.forge_id, kind: job.kind,
                attempt: job.attempts + 1, errorType: errorType(error),
            }, "Forge job will retry");
            const delay = Math.min(300, 2 ** Math.min(9, job.attempts));
            await client.query(
                `UPDATE "ForgeJob" SET attempts=attempts+1, available_at=now()+($2 * interval '1 second') WHERE id=$1`,
                [job.id, delay],
            );
            if (job.kind === "prepare" && job.attempts >= 2)
                await client.query(
                    `UPDATE "Forge" SET status='error',updated_at=now() WHERE id=$1 AND status='creating'`,
                    [job.forge_id],
                );
        }
        return true;
    } catch (error) {
        destroy = true;
        throw error;
    } finally {
        try {
            if (!destroy) await client.query("SELECT pg_advisory_unlock_all()");
        } catch {
            destroy = true;
        }
        client.release(destroy);
    }
}
