import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import env from "../../config/env.js";
import { HttpError, consumeWindow } from "../../http/common.js";
import { hashPassword } from "./auth.service.js";
import { loginSchema, registerSchema } from "./auth.schema.js";

export function recoveryToken(challenge: string) {
    const mac = createHmac("sha256", env.SESSION_SECRET).update("password-reset:v1:" + challenge).digest("base64url");
    return challenge + "." + mac;
}

const invalidLink = () => new HttpError(400, "This reset link is invalid, has expired, or has already been used.");

export const forgotPassword: RequestHandler = async (req, res) => {
    const { email } = loginSchema.pick({ email: true }).strict().parse(req.body);
    if (!env.RECOVERY_EMAIL_FROM || !env.AWS_REGION) throw new HttpError(503, "Recovery mail is unavailable.");
    await consumeWindow("recovery:" + email, 3);
    // One queued delivery per user. Repeated requests cannot invalidate a recently issued link.
    await db.$executeRaw`
        INSERT INTO "PasswordRecovery" (user_id,challenge,expires_at,available_at)
        SELECT id,${randomUUID()}::uuid,now()+interval '20 minutes',now() FROM "User" WHERE email=${email}
        ON CONFLICT (user_id) DO UPDATE SET challenge=excluded.challenge,expires_at=excluded.expires_at,
            available_at=excluded.available_at,attempts=0
        WHERE "PasswordRecovery".expires_at <= now()+interval '18 minutes'`;
    res.status(202).json({ accepted: true });
};

export const resetPassword: RequestHandler = async (req, res) => {
    const { token, password } = z.strictObject({
        token: z.string().max(90),
        password: registerSchema.shape.password,
    }).parse(req.body);
    const [challenge] = token.split(".");
    if (!z.uuid().safeParse(challenge).success) throw invalidLink();
    const expected = Buffer.from(recoveryToken(challenge!));
    const received = Buffer.from(token);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw invalidLink();
    const valid = await db.passwordRecovery.findUnique({ where: { challenge: challenge! }, select: { expires_at: true } });
    if (!valid || valid.expires_at <= new Date()) throw invalidLink();
    const password_hash = await hashPassword(password);
    await db.$transaction(async tx => {
        const used = await tx.$queryRaw<{ user_id: string }[]>`
          DELETE FROM "PasswordRecovery" WHERE challenge=${challenge}::uuid AND expires_at>now() RETURNING user_id`;
        if (!used[0]) throw invalidLink();
        await tx.user.update({ where: { id: used[0].user_id }, data: { password_hash, session_version: { increment: 1 } } });
    });
    res.sendStatus(204);
};
