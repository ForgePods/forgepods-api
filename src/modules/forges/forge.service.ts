import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import env from "../../config/env.js";
import { HttpError } from "../../http/common.js";
import { enqueue, fields, lockOwned, owned } from "./forge.repository.js";

export const name = z.string().trim().min(1).max(100);
export const createInput = z.strictObject({ name, templateId: z.uuid(), theme: z.enum(["ember", "tide", "moss", "lunar", "frost", "bloom", "dune", "arcade", "storm", "archive"]).default("ember") });
export function create(owner: string, input: z.infer<typeof createInput>, key: string) {
    const hash = createHash("sha256")
        .update(JSON.stringify(input.theme === "ember" ? [input.name, input.templateId] : [input.name, input.templateId, input.theme]))
        .digest("hex");
    return db.$transaction(async (tx) => {
        // Serialize submissions from this owner, including concurrent retries on different API replicas.
        const users = await tx.$queryRaw<unknown[]>`SELECT id FROM "User" WHERE id=${owner}::uuid AND NOT suspended FOR UPDATE`;
        if (!users.length) throw new HttpError(401, "Session expired");
        const previous = await tx.forge.findUnique({
            where: { owner_id_create_key: { owner_id: owner, create_key: key } },
        });
        if (previous) {
            if (previous.create_hash !== hash)
                throw new HttpError(409, "Idempotency key already used for another request");
            return { forge: await owned(owner, previous.id, tx), created: false };
        }
        const occupied = new Set((await tx.forge.findMany({ where: { owner_id: owner }, select: { station: true } })).map(row => row.station));
        if (occupied.size >= env.USER_FORGE_LIMIT)
            throw new HttpError(429, "Saved Forge limit reached");
        const template = await tx.template.findFirst({ where: { id: input.templateId, is_active: true } });
        if (!template) throw new HttpError(400, "Template is unavailable");
        const id = randomUUID();
        const slug =
            input.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "") || "forge";
        let station = 1;
        while (occupied.has(station)) station++;
        const forge = await tx.forge.create({
            data: {
                id,
                name: input.name,
                theme: input.theme,
                station,
                slug: slug + "-" + id,
                owner_id: owner,
                template_id: template.id,
                create_key: key,
                create_hash: hash,
                workspace: { create: {} },
                jobs: { create: { kind: "prepare" } },
            },
            select: fields,
        });
        return { forge, created: true };
    });
}

const cursorShape = z.tuple([z.iso.datetime(), z.uuid()]);
export async function list(owner: string, limit: number, cursor?: string) {
    let boundary;
    if (cursor) {
        try {
            const [time, id] = cursorShape.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
            const created_at = new Date(time);
            boundary = [{ created_at: { lt: created_at } }, { created_at, id: { lt: id } }];
        } catch {
            throw new HttpError(400, "Invalid cursor");
        }
    }
    const rows = await db.forge.findMany({
        where: { owner_id: owner, ...(boundary && { OR: boundary }) },
        select: fields,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const forges = rows.slice(0, limit);
    const last = forges.at(-1);
    const nextCursor =
        hasMore && last
            ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString("base64url")
            : null;
    return { forges, nextCursor };
}

export function rename(owner: string, id: string, value: string) {
    return db.$transaction(async (tx) => {
        const forge = await lockOwned(tx, owner, id);
        if (forge.status === "deleting") throw new HttpError(409, "Forge is being deleted");
        return tx.forge.update({ where: { id }, data: { name: value }, select: fields });
    });
}

export function remove(owner: string, id: string) {
    return db.$transaction(async (tx) => {
        const forge = await lockOwned(tx, owner, id);
        if (forge.status === "deleting") return;
        if (forge.workspace?.desired_state === "stopped" && forge.workspace.status !== "stopped")
            throw new HttpError(409, "Wait for your files to finish saving before deleting this Forge.");
        await tx.forge.update({ where: { id }, data: { status: "deleting" } });
        // Older Forge records can lack a workspace. Create the row for the cleanup acknowledgement.
        await tx.workspace.upsert({
            where: { forge_id: id },
            create: { forge_id: id, status: "stopping" },
            update: { desired_state: "stopped", status: "stopping", error_message: null },
        });
        await enqueue(tx, id, "DELETE_WORKSPACE");
        await enqueue(tx, id, "purge");
    });
}
