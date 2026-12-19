import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import app from "../dist/app.js";
import db from "../dist/config/database/prismaClient.js";

test("mail worker sends separate verification and password reset links", { timeout: 30000 }, async t => {
    const account = { username: "mail_" + randomUUID().slice(0, 8), email: randomUUID() + "@example.test", password: randomUUID() };
    const inbox = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json" }).end('{"MessageId":"test"}');
        inbox.emit("mail", JSON.parse(body));
    });
    const api = app.listen(0, "127.0.0.1");
    inbox.listen(0, "127.0.0.1");
    await Promise.all([once(inbox, "listening"), once(api, "listening")]);
    const origin = "http://127.0.0.1:" + api.address().port;
    const worker = spawn(process.execPath, ["dist/jobs/mail.js"], { env: {
        ...process.env, APP_ORIGIN: origin, AWS_ACCESS_KEY_ID: "testing", AWS_SECRET_ACCESS_KEY: "testing",
        AWS_ENDPOINT_URL: "http://127.0.0.1:" + inbox.address().port,
    }});
    t.after(async () => {
        worker.kill("SIGKILL");
        api.close();
        inbox.close();
        await db.user.deleteMany({ where: { email: account.email } });
        await db.$disconnect();
    });
    const post = (route, body) => fetch(origin + "/auth/" + route, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    async function request(route, body, page) {
        const received = once(inbox, "mail", { signal: AbortSignal.timeout(10000) });
        const result = await post(route, body);
        assert.ok(result.ok);
        const [mail] = await received;
        assert.equal(mail.Destination.ToAddresses[0], account.email);
        const link = new URL(mail.Content.Simple.Body.Text.Data.split("\n\n")[1]);
        assert.equal(link.origin + link.pathname, origin + page);
        return new URLSearchParams(link.hash.slice(1)).get("token");
    }
    const verify = await request("register", account, "/verify-email");
    const reset = await request("forgot-password", { email: account.email }, "/reset-password");
    assert.equal((await post("verify-email", { token: verify })).status, 400);
    assert.equal((await post("verify-email", { token: reset })).status, 400);
    const password = randomUUID();
    assert.equal((await post("reset-password", { token: reset, password })).status, 204);
    assert.equal((await post("login", { ...account, password })).status, 204);
});
