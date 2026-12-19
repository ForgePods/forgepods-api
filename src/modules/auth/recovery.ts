import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import env from "../../config/env.js";
import { HttpError, consumeWindow } from "../../http/common.js";
import { hashPassword } from "./auth.service.js";
import { loginSchema, registerSchema } from "./auth.schema.js";

export function recoveryToken(challenge: string, verification = false) {
    const mac = createHmac("sha256", env.SESSION_SECRET).update((verification ? "email-verify:v1:" : "password-reset:v1:") + challenge).digest("base64url");
    return challenge + "." + mac;
}

const invalidLink = () => new HttpError(400, "This link is invalid, has expired, or has already been used.");

export const forgotPassword: RequestHandler = requestLink(false);
export const resendVerification: RequestHandler = requestLink(true);

function requestLink(verification: boolean): RequestHandler {
    return async (req, res) => {
        const { email } = loginSchema.pick({ email: true }).strict().parse(req.body);
        if (!env.RECOVERY_EMAIL_FROM || !env.AWS_REGION) throw new HttpError(503, "Recovery mail is unavailable.");
        await consumeWindow("recovery:" + email, 3);
        // One queued delivery per user. Repeated requests cannot invalidate a recently issued link.
        await db.$executeRaw`
            INSERT INTO "PasswordRecovery" (user_id,challenge,expires_at,available_at,verification)
            SELECT id,${randomUUID()}::uuid,now()+interval '20 minutes',now(),${verification}
            FROM "User" WHERE email=${email} AND (NOT ${verification} OR NOT email_verified)
            ON CONFLICT (user_id) DO UPDATE SET verification=excluded.verification,challenge=excluded.challenge,expires_at=excluded.expires_at,
                available_at=excluded.available_at,attempts=0
            WHERE "PasswordRecovery".expires_at <= now()+interval '18 minutes'
               OR ("PasswordRecovery".verification AND NOT excluded.verification)`;
        res.status(202).json({ accepted: true });
    };
}

export const resetPassword: RequestHandler = consumeLink(false);
export const verifyEmail: RequestHandler = consumeLink(true);

function consumeLink(verification: boolean): RequestHandler {
    return async (req, res) => {
        const token = z.string().max(90).parse(req.body?.token);
        const challenge = z.uuid().safeParse(token.split(".")[0]);
        if (!challenge.success) throw invalidLink();
        const expected = Buffer.from(recoveryToken(challenge.data, verification));
        const received = Buffer.from(token);
        if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw invalidLink();

        const valid = await db.passwordRecovery.findUnique({
            where: { challenge: challenge.data, verification, expires_at: { gt: new Date() } },
        });
        if (!valid) throw invalidLink();
        const change = verification ? {} : { password_hash: await hashPassword(registerSchema.shape.password.parse(req.body.password)) };
        await db.$transaction(async tx => {
            const used = await tx.$queryRaw<{ user_id: string }[]>`
                DELETE FROM "PasswordRecovery" WHERE challenge=${challenge.data}::uuid
                AND verification=${verification} AND expires_at>now() RETURNING user_id`;
            if (!used[0]) throw invalidLink();
            // A completed password reset also proves ownership of the inbox.
            await tx.user.update({ where: { id: used[0].user_id },
                data: { ...change, email_verified: true, session_version: { increment: 1 } } });
        });
        res.sendStatus(204);
    };
}
