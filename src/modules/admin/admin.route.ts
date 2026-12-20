import { Router } from "express";
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import { appOrigin } from "../../config/env.js";
import { accountLimit, HttpError } from "../../http/common.js";
import { log } from "../../logger.js";
import { lockOwned } from "../forges/forge.repository.js";
import { requestStop, transition } from "../workspaces/workspace.service.js";

export const admin: Router = Router();
admin.use((req, res, next) => {
    if (res.locals.admin !== true) throw new HttpError(403, "Administrator access required");
    if (req.method === "POST" && (req.get("origin") !== appOrigin || !req.is("application/json")))
        throw new HttpError(403, "Expected a same-origin JSON request");
    next();
});

const read = accountLimit("READ_LIMIT", "admin-read");
const write = accountLimit("ACTION_LIMIT", "admin-write");
const size = 25;
const cursor = z.uuid().optional();
function page<T extends { id: string }>(rows: T[]) {
    return { items: rows.slice(0, size), next: rows.length > size ? rows[size - 1]!.id : null };
}

admin.get("/overview", read, async (_req, res) => {
    const [counts] = await db.$queryRaw<Record<string, number>[]>`
        SELECT (SELECT count(*)::int FROM "User") AS users,
               (SELECT count(*)::int FROM "Forge") AS forges,
               count(*) FILTER (WHERE status = 'ready' AND desired_state = 'running')::int AS active,
               count(*) FILTER (WHERE status = 'error')::int AS failed
        FROM "Workspace"`;
    res.json(counts);
});

// Keep email addresses out of URLs and proxy access logs. Both search keys are indexed.
admin.post("/users", read, async (req, res) => {
    const { after, search } = z.strictObject({ after: cursor, search: z.string().trim().max(254).default("") }).parse(req.body);
    const rows = await db.user.findMany({
        where: {
            ...(after && { id: { gt: after } }),
            ...(search && { OR: [{ username: search }, { email: search.toLowerCase() }] }),
        },
        orderBy: { id: "asc" }, take: size + 1,
        select: { id: true, username: true, email: true, email_verified: true, is_admin: true,
            suspended: true, created_at: true, _count: { select: { forges: true } } },
    });
    res.json(page(rows));
});

admin.get("/workspaces", read, async (req, res) => {
    const { after, owner, filter } = z.strictObject({
        after: cursor, owner: z.uuid().optional(), filter: z.enum(["all", "active", "failed"]).default("all"),
    }).parse(req.query);
    const rows = await db.workspace.findMany({
        where: {
            ...(after && { id: { gt: after } }),
            ...(owner && { forge: { owner_id: owner } }),
            ...(filter === "active" && { desired_state: "running", status: "ready" }),
            ...(filter === "failed" && { status: "error" }),
        },
        orderBy: { id: "asc" }, take: size + 1,
        select: { id: true, status: true, desired_state: true, last_activity_at: true, last_started_at: true,
            forge: { select: { id: true, name: true, status: true, owner: { select: { username: true } } } } },
    });
    res.json(page(rows));
});

admin.post("/users/:id/suspension", write, async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const { suspended } = z.strictObject({ suspended: z.boolean() }).parse(req.body);
    await db.$transaction(async tx => {
        // This update locks the user before looking for workspaces that need stopping.
        const changed = await tx.user.updateMany({
            where: { id, is_admin: false, suspended: !suspended },
            data: { suspended, session_version: { increment: 1 } },
        });
        if (!changed.count) throw new HttpError(409, "Account unavailable or already changed");
        if (!suspended) return;
        const running = await tx.forge.findMany({
            where: { owner_id: id, status: "active", workspace: { desired_state: "running" } },
            select: { id: true }, orderBy: { id: "asc" },
        });
        for (const forge of running) {
            const current = await lockOwned(tx, id, forge.id);
            if (current.status === "active" && current.workspace?.desired_state === "running")
                await requestStop(tx, forge.id);
        }
    });
    log.info({ actor: res.locals.user.id, target: id, suspended }, "Admin account change");
    res.sendStatus(204);
});

admin.post("/workspaces/:id/stop", write, async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const row = await db.workspace.findUnique({ where: { id }, select: { forge: { select: { id: true, owner_id: true } } } });
    if (!row) throw new HttpError(404, "Workspace not found");
    const result = await transition(row.forge.owner_id, row.forge.id, false);
    log.info({ actor: res.locals.user.id, workspace: id }, "Admin workspace stop");
    res.status(202).json({ status: result.status });
});
