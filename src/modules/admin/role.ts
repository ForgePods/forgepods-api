// Operator-only command. Never mount role changes on an HTTP route.
import { z } from "zod";
import db from "../../config/database/prismaClient.js";
import { log } from "../../logger.js";

const input = z.tuple([z.enum(["grant", "revoke"]), z.uuid(), z.email()]).safeParse(process.argv.slice(2));
if (!input.success) {
    console.error("Usage: node dist/modules/admin/role.js grant|revoke USER_UUID VERIFIED_EMAIL");
    process.exitCode = 1;
} else {
    const [action, id, email] = input.data;
    const grant = action === "grant";
    try {
        const result = await db.user.updateMany({
            where: { id, email: email.toLowerCase(), email_verified: true, suspended: false, is_admin: !grant },
            data: { is_admin: grant, session_version: { increment: 1 } },
        });
        if (result.count === 1) log.info({ action, target: id }, "Admin role changed. Sign in again.");
        else {
            console.error("No change. Check account identity, verification, suspension and existing role.");
            process.exitCode = 1;
        }
    } finally {
        await db.$disconnect();
    }
}
