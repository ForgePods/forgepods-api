import type { Request, Response } from "express";
import env from "../../config/env.js";
import { registerSchema, loginSchema } from "./auth.schema.js";
import * as auth from "./auth.service.js";

const cookieName = "forgepods_session";

export async function register(req: Request, res: Response) {
    const input = registerSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid registration details", issues: input.error.issues });
    const user = await auth.register(input.data);
    if (!user) return res.status(409).json({ error: "Username or email already in use" });
    return res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: "Invalid login details" });
    const token = await auth.login(input.data);
    if (!token) return res.status(401).json({ error: "Invalid email or password" });
    return res.cookie(cookieName, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.NODE_ENV === "production",
        path: "/",
        maxAge: auth.sessionLifetimeMs,
    }).sendStatus(204);
}

export async function me(req: Request, res: Response) {
    const prefix = cookieName + "=";
    const cookie = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(prefix));
    const user = await auth.getSessionUser(cookie?.slice(prefix.length) ?? "");
    if (!user) return res.status(401).json({ error: "Authentication required" });
    return res.json({ user });
}
