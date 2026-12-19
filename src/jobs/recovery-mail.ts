import db from "../config/database/prismaClient.js";
import { appOrigin } from "../config/env.js";
import { recoveryToken } from "../modules/auth/recovery.js";

export async function deliverOne(send: (to: string, link: string, verification: boolean) => Promise<void>) {
    const [job] = await db.$queryRaw<{ challenge: string; email: string; attempts: number; verification: boolean }[]>`
        WITH due AS (
            SELECT user_id FROM "PasswordRecovery" WHERE available_at<=now() AND expires_at>now()
            ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED
        ), claimed AS (
            UPDATE "PasswordRecovery" r SET available_at=now()+interval '2 minutes', attempts=attempts+1
            FROM due WHERE r.user_id=due.user_id RETURNING r.user_id,r.challenge,r.attempts,r.verification
        ) SELECT c.challenge,c.attempts,c.verification,u.email FROM claimed c JOIN "User" u ON u.id=c.user_id`;
    if (!job) return false;
    try {
        const page = job.verification ? "/verify-email" : "/reset-password";
        const token = recoveryToken(job.challenge, job.verification);
        await send(job.email, appOrigin + page + "#token=" + token, job.verification);
    } catch {
        await db.passwordRecovery.updateMany({ where: { challenge: job.challenge }, data: {
            available_at: new Date(Date.now() + Math.min(120, 5 * 2 ** Math.min(job.attempts, 5)) * 1000),
        } });
        throw new Error("Recovery email delivery failed");
    }
    await db.passwordRecovery.updateMany({ where: { challenge: job.challenge }, data: { available_at: null } });
    return true;
}
