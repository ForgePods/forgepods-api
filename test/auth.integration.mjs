import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import app from "../dist/app.js";
import prisma from "../dist/config/database/prismaClient.js";

test("register, log in, and read the authenticated user", async t => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
    const account = { username: "test_" + suffix, email: suffix + "@example.test", password: randomUUID() };
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await prisma.user.deleteMany({ where: { email: account.email } });
        await prisma.$disconnect();
    });

    const url = "http://127.0.0.1:" + server.address().port + "/auth";
    const post = (path, body) => fetch(url + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });

    assert.equal((await post("/register", {})).status, 400);
    const created = await post("/register", account);
    assert.equal(created.status, 201);
    const { user } = await created.json();
    assert.deepEqual(Object.keys(user).sort(), ["email", "id", "username"]);
    assert.equal(user.email, account.email);
    assert.equal((await post("/register", account)).status, 409);
    assert.equal((await post("/login", { ...account, password: "incorrect" })).status, 401);
    assert.equal((await fetch(url + "/me")).status, 401);

    const login = await post("/login", { ...account, email: account.email.toUpperCase() });
    assert.equal(login.status, 204);
    const header = login.headers.get("set-cookie");
    assert.match(header, /HttpOnly/i);
    const cookie = header.split(";")[0];
    const me = await fetch(url + "/me", { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { user: { ...user, outfit: "scout" } });
    const tampered = cookie.slice(0, -1) + (cookie.endsWith("0") ? "1" : "0");
    assert.equal((await fetch(url + "/me", { headers: { cookie: tampered } })).status, 401);
});
