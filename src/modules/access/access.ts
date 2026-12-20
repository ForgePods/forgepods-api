import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RequestHandler } from "express";
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import env, { appOrigin } from "../../config/env.js";
import { verifiedSession } from "../auth/auth.service.js";
import { consumeWindow, cookieName, cookieValue, HttpError } from "../../http/common.js";
import { owned } from "../forges/forge.repository.js";

const ticketLifetime = 60_000;
export const grantCookie = "__Host-forgepods_workspace";
export type Audience = "editor" | "preview";
export type Site = { id: string; audience: Audience; host: string };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const sign = (value: string) =>
    createHmac("sha256", env.SESSION_SECRET)
        .update("workspace-grant:" + value)
        .digest("base64url");

export function resolveSite(host: string | undefined): Site | null {
    const suffix = "." + env.WORKSPACE_BASE_DOMAIN;
    if (!host?.endsWith(suffix)) return null;
    const label = host.slice(0, -suffix.length);
    const preview = label.startsWith("preview-");
    const id = preview ? label.slice(8) : label;
    if (!z.uuid().safeParse(id).success) throw new HttpError(404, "Unknown workspace");
    return { id, host, audience: preview ? "preview" : "editor" };
}
export const launch: RequestHandler = async (req, res) => {
    const audience = z.enum(["preview", "editor"]).parse(req.params.audience);
    const forge = await owned(res.locals.user.id, z.uuid().parse(req.params.id));
    if (
        forge.status !== "active" ||
        forge.workspace?.desired_state !== "running" ||
        forge.workspace.status !== "ready"
    )
        throw new HttpError(409, "Workspace is not ready");
    const session = verifiedSession(cookieValue(req.headers.cookie, cookieName));
    if (!session) throw new HttpError(401, "Session expired");
    const token = randomBytes(32).toString("base64url");
    await db.accessTicket.create({
        data: {
            digest: digest(token),
            forge_id: forge.id,
            owner_id: res.locals.user.id,
            audience,
            session_hash: session.digest,
            session_version: session.version,
            session_end: session.end,
            expires_at: new Date(Math.min(session.end.getTime(), Date.now() + ticketLifetime)),
        },
    });
    const host = (audience === "preview" ? "preview-" : "") + forge.id + "." + env.WORKSPACE_BASE_DOMAIN;
    const nonce = randomBytes(18).toString("base64url");
    res.set({
        "Referrer-Policy": "origin",
        "Content-Security-Policy": `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action https://${host}; script-src 'nonce-${nonce}'`,
    });
    res.type("html").send(
        `<!doctype html><title>Open workspace</title><form method="post" action="https://${host}/.forgepods/access"><input type="hidden" name="ticket" value="${token}"><button>Open ${audience}</button></form><script nonce="${nonce}">document.forms[0].submit()</script>`,
    );
};

async function readyWorkspace(owner: string, id: string, version: number) {
    return db.workspace.findFirst({
        where: {
            forge_id: id,
            desired_state: "running",
            status: "ready",
            forge: { owner_id: owner, owner: { session_version: version, email_verified: true, suspended: false }, status: "active" },
        },
        select: { last_started_at: true },
    });
}
export const exchange: RequestHandler = async (req, res) => {
    const site: Site = res.locals.site;
    if (req.get("origin") !== appOrigin) throw new HttpError(403, "Invalid handoff origin");
    const token = z
        .string()
        .regex(/^[\w-]{43}$/)
        .parse(req.body?.ticket);
    const rows = await db.$queryRaw<
        { owner_id: string; session_hash: string; session_end: Date; session_version: number }[]
    >`DELETE FROM "AccessTicket"
        WHERE digest=${digest(token)} AND forge_id=${site.id}::uuid AND audience=${site.audience} AND expires_at>now() RETURNING owner_id,session_hash,session_end,session_version`;
    const owner = rows[0]?.owner_id;
    if (!owner) throw new HttpError(403, "Invalid or expired access ticket");
    const ready = await readyWorkspace(owner, site.id, rows[0]!.session_version);
    if (!ready) throw new HttpError(409, "Workspace is not ready");
    const session = rows[0]!;
    if (await db.revokedSession.findUnique({ where: { digest: session.session_hash } }))
        throw new HttpError(401, "Session ended");
    const maxAge = Math.min(60 * 60_000, session.session_end.getTime() - Date.now());
    const value = [
        owner,
        session.session_hash,
        site.host,
        Date.now() + maxAge,
        ready.last_started_at?.getTime() ?? 0,
        session.session_version,
    ].join("~");
    res.cookie(grantCookie, value + "~" + sign(value), {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge,
    });
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).redirect(303, "/");
};

export async function authorize(req: IncomingMessage, site: Site, openingSocket = false) {
    const token = cookieValue(req.headers.cookie, grantCookie);
    const fields = token.split("~");
    const mac = fields.pop();
    const [owner, sessionHash, host, expires, started, version] = fields;
    if (
        !owner ||
        !sessionHash ||
        host !== site.host ||
        !expires ||
        !started ||
        !mac ||
        (fields.length !== 5 && fields.length !== 6) ||
        (version !== undefined && !/^\d{1,10}$/.test(version)) ||
        !/^\d{13}$/.test(expires) ||
        Number(expires) <= Date.now()
    )
        throw new HttpError(401, "Open this workspace from the dashboard");
    const expected = Buffer.from(sign(fields.join("~")));
    const actual = Buffer.from(mac);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
        throw new HttpError(401, "Invalid workspace session");
    if (openingSocket) await consumeWindow("ws:" + site.audience + ":" + owner, env.WS_CONNECT_LIMIT);
    const [ready, revoked] = await Promise.all([
        readyWorkspace(owner, site.id, Number(version ?? 0)),
        db.revokedSession.findUnique({ where: { digest: sessionHash } }),
    ]);
    if (revoked || !ready || String(ready.last_started_at?.getTime() ?? 0) !== started)
        throw new HttpError(403, "Workspace session has ended");
    return Number(expires);
}
export async function touch(id: string) {
    await db.workspace.updateMany({
        where: {
            forge_id: id,
            desired_state: "running",
            OR: [{ last_activity_at: null }, { last_activity_at: { lt: new Date(Date.now() - 60_000) } }],
        },
        data: { last_activity_at: new Date() },
    });
}
