import type { Request, Response } from "express";
import env from "../../config/env.js";
import { registerSchema, loginSchema } from "./auth.schema.js";
import * as auth from "./auth.service.js";

import { cookieName, cookieValue } from "../../http/common.js";

export async function register(req: Request, res: Response) {
    const input = registerSchema.safeParse(req.body);
    if (!input.success)
        return res.status(400).json({ error: "Invalid registration details", issues: input.error.issues });
    const user = await auth.register(input.data);
    if (!user) return res.status(409).json({ error: "Username or email already in use" });
    return res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid login details" });
    const token = await auth.login(input.data);
    if (!token) return res.status(401).json({ error: "Invalid email or password" });
    return res
        .cookie(cookieName, token, {
            httpOnly: true,
            sameSite: "lax",
            secure: env.NODE_ENV === "production",
            path: "/",
            maxAge: auth.sessionLifetimeMs,
        })
        .sendStatus(204);
}

export function me(_req: Request, res: Response) {
    return res.json({ user: res.locals.user });
}

export async function logout(req: Request, res: Response) {
    await auth.revoke(cookieValue(req.headers.cookie, cookieName));
    return res
        .clearCookie(cookieName, {
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            secure: env.NODE_ENV === "production",
        })
        .sendStatus(204);
}
