import db from "../../config/database/prismaClient.js";
import env from "../../config/env.js";
import { HttpError } from "../../http/common.js";
import { enqueue, lockOwned, owned, type Tx } from "../forges/forge.repository.js";

export function workspaceView(forge: Awaited<ReturnType<typeof owned>>) {
    const w = forge.workspace;
    const available = forge.status === "active" && w?.desired_state === "running" && w.status === "ready";
    const base = "/forges/" + forge.id + "/workspace/access/";
    return {
        desiredState: w?.desired_state ?? "stopped",
        status: w?.status ?? "stopped",
        lastStartedAt: w?.last_started_at ?? null,
        lastStoppedAt: w?.last_stopped_at ?? null,
        editorUrl: available ? base + "editor" : null,
        previewUrl: available ? base + "preview" : null,
    };
}

export async function requestStop(tx: Tx, forgeId: string) {
    await tx.workspace.update({
        where: { forge_id: forgeId },
        data: { desired_state: "stopped", status: "stopping", error_message: null },
    });
    await enqueue(tx, forgeId, "STOP_WORKSPACE");
}

export function transition(owner: string, id: string, start: boolean) {
    return db.$transaction(async (tx) => {
        // Serialize starts with suspension before locking the Forge and Workspace.
        if (start) {
            const users = await tx.$queryRaw<unknown[]>`SELECT id FROM "User" WHERE id=${owner}::uuid AND NOT suspended FOR SHARE`;
            if (!users.length) throw new HttpError(401, "Session expired");
        }
        let forge = await lockOwned(tx, owner, id);
        if (forge.status !== "active") throw new HttpError(409, "Forge is not active");
        if (!forge.workspace) {
            await tx.workspace.create({ data: { forge_id: id } });
            forge = await owned(owner, id, tx);
        }
        const w = forge.workspace!;
        if (start) {
            if (w.status === "stopping" || (w.desired_state === "stopped" && w.status !== "stopped")) {
                throw new HttpError(409, "Workspace is finishing its previous stop");
            }
            if (w.desired_state !== "running" || w.status === "error") {
                // Short, database-wide admission section. Capacity stays reserved through final upload.
                await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(842693,1)`;
                const reserved = {
                    OR: [{ desired_state: "running" as const }, { status: { not: "stopped" as const } }],
                };
                if (w.status === "stopped" && w.desired_state === "stopped") {
                    if (
                        (await tx.workspace.count({ where: { ...reserved, forge: { owner_id: owner } } })) >=
                        env.USER_WORKSPACE_LIMIT
                    )
                        throw new HttpError(429, "Running workspace limit reached");
                    if ((await tx.workspace.count({ where: reserved })) >= env.TOTAL_WORKSPACE_LIMIT)
                        throw new HttpError(503, "Workspace capacity is currently full");
                }
                await tx.workspace.update({
                    where: { id: w.id },
                    data: {
                        desired_state: "running",
                        status: "starting",
                        last_activity_at: new Date(),
                        error_message: null,
                    },
                });
                await enqueue(tx, id, "START_WORKSPACE");
            }
        } else if (w.desired_state !== "stopped" || w.status === "error") {
            await requestStop(tx, id);
        }
        return workspaceView(await owned(owner, id, tx));
    });
}
