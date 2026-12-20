import { report } from "../sentry.js";
import { errorType } from "../logger.js";
import type { RequestHandler, ErrorRequestHandler } from "express";
import { createHmac } from "node:crypto";
import { ZodError } from "zod";
import env, { appOrigin } from "../config/env.js";
import prisma from "../config/database/prismaClient.js";
import { getSessionUser } from "../modules/auth/auth.service.js";

export class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}
export const cookieName = env.NODE_ENV === "production" ? "__Host-forgepods_session" : "forgepods_session";
export function cookieValue(header: string | undefined, name: string) {
    const matches = header
        ?.split(";")
        .map((item) => item.trim())
        .filter((item) => item.startsWith(name + "="));
    return matches?.length === 1 ? matches[0]!.slice(name.length + 1) : "";
}
export const requireUser: RequestHandler = async (req, res, next) => {
    const user = await getSessionUser(cookieValue(req.headers.cookie, cookieName));
    if (!user) throw new HttpError(401, "Authentication required");
    const { is_admin, ...profile } = user;
    res.locals.admin = is_admin;
    res.locals.user = profile;
    next();
};
export const browserGuard: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const origin = req.get("origin");
        if (
            (origin && origin !== appOrigin) ||
            (!origin && (req.get("sec-fetch-site") || req.get("referer")))
        ) {
            throw new HttpError(403, "Untrusted request origin");
        }
    }
    next();
};
export class RateLimitError extends HttpError {
    constructor(readonly retryAfter: number) {
        super(429, "Too many requests");
    }
}
export async function consumeWindow(key: string, limit: number) {
    const hash = createHmac("sha256", env.SESSION_SECRET).update(key).digest("hex");
    const [window] = await prisma.$queryRaw<{ hits: number; retry_after: number }[]>`
        INSERT INTO "AuthWindow" (key,hits,expires_at) VALUES (${hash},1,now()+interval '1 minute')
        ON CONFLICT (key) DO UPDATE SET
        hits=CASE WHEN "AuthWindow".expires_at <= now() THEN 1 ELSE LEAST("AuthWindow".hits+1, ${limit}::int + 1) END,
        expires_at=CASE WHEN "AuthWindow".expires_at <= now() THEN excluded.expires_at ELSE "AuthWindow".expires_at END
        RETURNING hits, GREATEST(1, ceil(extract(epoch FROM expires_at - now()))::int) AS retry_after`;
    if (window!.hits > limit) throw new RateLimitError(window!.retry_after);
}
type AccountBudget = "READ_LIMIT" | "ACTION_LIMIT" | "ACCESS_LIMIT";
export function accountLimit(budget: AccountBudget, scope: string = budget): RequestHandler {
    return async (_req, res, next) => {
        await consumeWindow(scope + ":" + res.locals.user.id, env[budget]);
        next();
    };
}
export const limitAuth: RequestHandler = async (req, _res, next) => {
    await consumeWindow("ip:" + (req.ip ?? "unknown"), env.AUTH_IP_LIMIT);
    if (typeof req.body?.email === "string") {
        await consumeWindow("email:" + req.body.email.trim().slice(0, 254).toLowerCase(), 10);
    }
    next();
};
export const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status =
        err instanceof HttpError
            ? err.status
            : err instanceof ZodError || err.type === "entity.parse.failed"
              ? 400
              : err.type === "entity.too.large"
                ? 413
                : 500;
    if (status >= 500) {
        report(err);
        res.locals.errorType = errorType(err);
    }
    if (err instanceof RateLimitError) res.set("Retry-After", String(err.retryAfter));
    res.status(status).json({
        error: err instanceof HttpError ? err.message : status === 500 ? "Request failed" : "Invalid request",
    });
};
