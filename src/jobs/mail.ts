import { report } from "../sentry.js";
import { log } from "../logger.js";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { setTimeout as sleep } from "node:timers/promises";
import db from "../config/database/prismaClient.js";
import env from "../config/env.js";
import { deliverOne } from "./recovery-mail.js";

const from = env.RECOVERY_EMAIL_FROM;
if (!from || !env.AWS_REGION) throw new Error("Set RECOVERY_EMAIL_FROM and AWS_REGION for the recovery mail worker");
const ses = new SESv2Client({ region: env.AWS_REGION, maxAttempts: 2, requestHandler: { connectionTimeout: 4000, requestTimeout: 12000 } });
let stopping = false;
for (const signal of ["SIGTERM","SIGINT"]) process.once(signal, () => { stopping = true; });
let cleanup = 0;
try {
    while (!stopping) {
        try {
            if (Date.now() >= cleanup) {
                await db.passwordRecovery.deleteMany({ where: { expires_at: { lte: new Date() } } });
                cleanup = Date.now() + 60_000;
            }
            const sent = await deliverOne(async (to, link, verification) => {
                const action = verification ? "Verify your ForgePods email" : "Choose a new ForgePods password";
                await ses.send(new SendEmailCommand({
                    FromEmailAddress: from, Destination: { ToAddresses: [to] },
                    Content: { Simple: {
                        Subject: { Data: verification ? action : "Your ForgePods password reset" },
                        Body: { Text: { Data: action + " using this one-time link within 20 minutes:\n\n" + link + "\n\nIf you didn’t request this, you can ignore this email." } },
                    } },
                }));
            });
            if (!sent) await sleep(1500);
        } catch (error) {
            report(error, "mail");
            log.warn("Recovery mail worker will retry");
            await sleep(3000);
        }
    }
} finally {
    ses.destroy();
    await db.$disconnect();
}
