import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import app from "../dist/app.js";
import db from "../dist/config/database/prismaClient.js";
import { appOrigin } from "../dist/config/env.js";
import { hashPassword, login } from "../dist/modules/auth/auth.service.js";
import { transition } from "../dist/modules/workspaces/workspace.service.js";

test("admin access, scoped results, safe stop and account suspension", async t => {
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const root = "http://127.0.0.1:" + server.address().port;
    const suffix = randomUUID();
    const password = randomUUID();
    const password_hash = await hashPassword(password);
    const template = await db.template.create({ data: {
        slug: suffix, name: "demo", language: "js", workspace_image: "hidden", s3_prefix: "hidden",
    } });
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await db.user.deleteMany({ where: { email: { endsWith: suffix + "@example.test" } } });
        await db.template.delete({ where: { id: template.id } });
        await db.$disconnect();
    });
    async function account(is_admin) {
        const email = randomUUID().slice(0, 6) + suffix + "@example.test";
        const user = await db.user.create({ data: { username: randomUUID().slice(0, 8), email,
            email_verified: true, password_hash, is_admin } });
        return { ...user, token: await login({ email, password }) };
    }
    const admin = await account(false), member = await account(false);
    const role = (action, email) => execFileSync(process.execPath, ["dist/modules/admin/role.js", action, admin.id, email], { stdio: "pipe" });
    assert.throws(() => role("grant", member.email));
    role("grant", admin.email);
    assert.equal((await call("/auth/admin/overview", admin.token)).status, 401);
    admin.token = await login({ email: admin.email, password });
    function call(path, token, body, origin = appOrigin) {
        return fetch(root + path, {
            method: body ? "POST" : "GET", body: JSON.stringify(body),
            headers: { cookie: "forgepods_session=" + token, "content-type": "application/json", ...(origin && { origin }) },
        });
    }
    const api = (path, body) => call("/auth/admin/" + path, admin.token, body);
    const target = "users/" + member.id + "/suspension";
    const suspend = { suspended: true };
    assert.equal((await call("/auth/admin/overview", "")).status, 401);
    assert.equal((await call("/auth/admin/overview", member.token)).status, 403);
    assert.equal((await call("/auth/admin/" + target, member.token, suspend)).status, 403);
    for (const origin of ["", "https://other.example"]) {
        assert.equal((await call("/auth/admin/" + target, admin.token, suspend, origin)).status, 403);
    }
    assert.equal((await api(target, { ...suspend, is_admin: true })).status, 400);
    assert.equal((await api("users/" + admin.id + "/suspension", suspend)).status, 409);
    assert.equal((await api("workspaces?after=broken")).status, 400);
    const userPage = await (await api("users", { search: member.email })).json();
    assert.deepEqual(userPage.items.map(u => u.id), [member.id]);
    assert.ok(!("password_hash" in userPage.items[0]) && !("session_version" in userPage.items[0]));
    const before = await (await api("overview")).json();
    for (const station of [1, 2, 3]) {
        await db.forge.create({ data: { owner_id: member.id, template_id: template.id, station,
            name: "Demo", slug: "demo" + station, status: "active", workspace: { create: {
                status: station === 3 ? "error" : "ready", desired_state: "running", error_message: "hidden",
            } } } });
    }
    const summary = await api("overview");
    assert.equal(summary.headers.get("cache-control"), "no-store");
    assert.deepEqual(await summary.json(), { ...before, active: before.active + 2, failed: before.failed + 1, forges: before.forges + 3 });
    const list = async filter => (await (await api("workspaces?owner=" + member.id + "&filter=" + filter)).json()).items;
    const active = await list("active");
    assert.equal(active.length, 2);
    const failed = await list("failed");
    assert.equal(failed.length, 1);
    assert.ok(!JSON.stringify(failed).includes("hidden"));
    const stop = "workspaces/" + active[0].id + "/stop";
    assert.equal((await call("/auth/admin/" + stop, member.token, {})).status, 403);
    assert.equal((await api(stop, {})).status, 202);
    assert.equal((await api(stop, {})).status, 202);
    assert.equal((await api(target, suspend)).status, 204);
    assert.equal((await api(target, suspend)).status, 409);
    assert.equal((await call("/auth/me", member.token)).status, 401);
    assert.equal(await login({ email: member.email, password }), null);
    assert.equal(await db.forgeJob.count({ where: { forge: { owner_id: member.id }, kind: "STOP_WORKSPACE" } }), 3);
    assert.ok((await list("all")).every(w => w.status === "stopping" && w.desired_state === "stopped"));
    await assert.rejects(transition(member.id, active[1].forge.id, true), { status: 401 });
    assert.equal((await api(target, { suspended: false })).status, 204);
    assert.equal((await call("/auth/me", member.token)).status, 401);
    assert.ok(await login({ email: member.email, password }));
    role("revoke", admin.email);
    assert.equal((await api("overview")).status, 401);
    admin.token = await login({ email: admin.email, password });
    assert.equal((await api("overview")).status, 403);
});
