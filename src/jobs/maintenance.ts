import env from "../config/env.js";
import db from "../config/database/prismaClient.js";
import { lockOwned } from "../modules/forges/forge.repository.js";
import { requestStop } from "../modules/workspaces/workspace.service.js";
import { HttpError } from "../http/common.js";

export async function maintain() {
    const now = new Date();
    await db.revokedSession.deleteMany({ where: { expires_at: { lte: now } } });
    await db.accessTicket.deleteMany({ where: { expires_at: { lte: now } } });
    await db.authWindow.deleteMany({ where: { expires_at: { lte: now } } });
    const before = new Date(Date.now() - env.IDLE_MINUTES * 60_000);
    const candidates = await db.workspace.findMany({
        where: {
            desired_state: "running",
            status: "ready",
            OR: [{ last_activity_at: { lt: before } }, { last_activity_at: null }],
        },
        take: 50,
        select: { forge_id: true, forge: { select: { owner_id: true } } },
    });
    for (const row of candidates) {
        try {
            await db.$transaction(async (tx) => {
                const forge = await lockOwned(tx, row.forge.owner_id, row.forge_id);
                if (
                    forge.status !== "active" ||
                    forge.workspace?.desired_state !== "running" ||
                    forge.workspace.status !== "ready"
                )
                    return;
                const w = await tx.workspace.findUniqueOrThrow({ where: { forge_id: row.forge_id } });
                const last = Math.max(
                    w.last_activity_at?.getTime() ?? 0,
                    w.last_started_at?.getTime() ?? 0,
                    w.created_at.getTime(),
                );
                if (last < before.getTime()) await requestStop(tx, row.forge_id);
            });
        } catch (error) {
            if (!(error instanceof HttpError && error.status === 404)) throw error;
        }
    }
}
