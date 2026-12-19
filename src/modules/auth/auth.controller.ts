import type { Request, Response } from "express";
import env from "../../config/env.js";
import { registerSchema, loginSchema } from "./auth.schema.js";
import * as auth from "./auth.service.js";

import { z } from "zod";
import { updatePlayer } from "./auth.repository.js";
import { cookieName, cookieValue } from "../../http/common.js";

export async function register(req: Request, res: Response) {
    const input = registerSchema.safeParse(req.body);
    if (!input.success)
        return res.status(400).json({ error: "Invalid registration details", issues: input.error.issues });
    if (!env.RECOVERY_EMAIL_FROM || !env.AWS_REGION)
        return res.status(503).json({ error: "Verification email is unavailable." });
    const user = await auth.register(input.data);
    if (!user) return res.status(409).json({ error: "Username or email already in use" });
    return res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid login details" });
    const token = await auth.login(input.data);
    if (token === false) return res.status(403).json({ code: "VERIFY_EMAIL", error: "Verify your email before logging in." });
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

const playerChanges = z.strictObject({
    username: registerSchema.shape.username.optional(),
    outfit: z.enum(["scout", "pilot", "botanist", "mechanic"]).optional(),
}).refine(data => Object.keys(data).length > 0);

export async function patchMe(req: Request, res: Response) {
    const data = playerChanges.parse(req.body);
    const user = await updatePlayer(res.locals.user.id, {
        ...(data.username !== undefined && { username: data.username }),
        ...(data.outfit !== undefined && { outfit: data.outfit }),
    });
    if (!user) return res.status(409).json({ error: "Username is already in use" });
    return res.json({ user });
}
