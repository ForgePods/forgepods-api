import assert from "node:assert/strict";
import { deliverOne } from "../dist/jobs/recovery-mail.js";

export async function verificationToken(email) {
    let token;
    await deliverOne(async (to, link) => {
        assert.equal(to, email);
        const url = new URL(link);
        assert.equal(url.pathname, "/verify-email");
        token = new URLSearchParams(url.hash.slice(1)).get("token");
    });
    assert.ok(token);
    return token;
}
