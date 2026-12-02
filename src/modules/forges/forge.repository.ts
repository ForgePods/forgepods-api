import { Prisma } from "../../generated/prisma/client.js";
import db from "../../config/database/prismaClient.js";
import { HttpError } from "../../http/common.js";
import { templateFields } from "../templates/templates.route.js";

export type Tx = Prisma.TransactionClient;
export const fields = {
    id: true,
    name: true,
    slug: true,
    theme: true,
    station: true,
    status: true,
    created_at: true,
    updated_at: true,
    template: { select: templateFields },
    workspace: {
        select: { id: true, desired_state: true, status: true, last_started_at: true, last_stopped_at: true },
    },
} as const;

export async function owned(owner: string, id: string, tx: Tx = db) {
    const forge = await tx.forge.findFirst({ where: { id, owner_id: owner }, select: fields });
    if (!forge) throw new HttpError(404, "Forge not found");
    return forge;
}

// All lifecycle requests take these row locks in the same order.
export async function lockOwned(tx: Tx, owner: string, id: string) {
    const rows =
        (await tx.$queryRaw`SELECT id FROM "Forge" WHERE id=${id}::uuid AND owner_id=${owner}::uuid FOR UPDATE`) as unknown[];
    if (!rows.length) throw new HttpError(404, "Forge not found");
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE forge_id=${id}::uuid FOR UPDATE`;
    return owned(owner, id, tx);
}
export function enqueue(tx: Tx, forge_id: string, kind: string) {
    return tx.forgeJob.create({ data: { forge_id, kind } });
}
