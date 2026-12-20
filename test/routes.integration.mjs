import { verificationToken } from "./verify.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import http, { request, createServer } from "node:http";
import net from "node:net";
import test from "node:test";
import { Pool } from "pg";
import app from "../dist/app.js";
import db from "../dist/config/database/prismaClient.js";
import { runOne } from "../dist/jobs/runner.js";
import { maintain } from "../dist/jobs/maintenance.js";
import env, { appOrigin } from "../dist/config/env.js";
import { handleUpgrades } from "../dist/modules/access/gateway.js";

test("dashboard, retries, private access, stop and asynchronous deletion", async (t) => {
    assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL, "Use the dedicated test database");
    assert.equal(await db.forge.count(), 0, "Use an empty test database for lifecycle tests");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const server = app.listen(0, "127.0.0.1");
    handleUpgrades(server);
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const suffix = randomUUID();
    const accounts = [];
    const template = await db.template.create({
        data: {
            name: "JavaScript",
            slug: suffix,
            language: "js",
            s3_prefix: "templates/node",
            workspace_image: "test-node",
        },
    });
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        await db.user.deleteMany({ where: { id: { in: accounts } } });
        await db.template.delete({ where: { id: template.id } });
        await db.accessTicket.deleteMany({ where: { owner_id: { in: accounts } } });
        await pool.end();
        await db.$disconnect();
    });
    function call(path, method = "GET", cookie = "", body, headers = {}) {
        return fetch(base + path, {
            method,
            redirect: "manual",
            headers: { cookie, "content-type": "application/json", ...headers },
            ...(body && { body: JSON.stringify(body) }),
        });
    }
    // Use Node HTTP for a virtual hostname. Node fetch can rewrite Host on redirects.
    function hostCall(host, path, method = "GET", headers = {}, body = "") {
        return new Promise((resolve, reject) => {
            const req = request(base + path, { method, headers: { host, ...headers } }, (res) => {
                let data = "";
                res.on("data", (c) => (data += c));
                res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data }));
            });
            req.on("error", reject);
            req.end(body);
        });
    }
    async function account() {
        const username = "u" + randomUUID().replaceAll("-", "").slice(0, 20);
        const body = { username, email: username + "@example.test", password: randomUUID() };
        const register = await call("/auth/register", "POST", "", body);
        assert.equal(register.status, 201);
        accounts.push((await register.json()).user.id);
        const token = await verificationToken(body.email);
        assert.equal((await call("/auth/verify-email", "POST", "", { token })).status, 204);
        return (await call("/auth/login", "POST", "", body)).headers.get("set-cookie").split(";")[0];
    }
    const alice = await account(),
        bob = await account();
    const input = { name: "Hello Node", templateId: template.id };
    const key = { "Idempotency-Key": suffix };
    const create = () => call("/forges", "POST", alice, input, key);
    assert.equal((await call("/ready")).status, 200);
    assert.equal((await call("/templates")).status, 401);
    assert.ok(
        (await (await call("/templates", "GET", alice)).json()).templates.some(
            (x) => x.id === template.id && !("workspace_image" in x),
        ),
    );
    assert.equal(
        (await call("/forges", "POST", alice, input, { ...key, origin: "https://foreign.example" })).status,
        403,
    );
    const responses = await Promise.all([create(), create()]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
    const { forge } = await responses[0].json();
    assert.equal((await responses[1].json()).forge.id, forge.id);
    const url = "/forges/" + forge.id,
        w = url + "/workspace";
    assert.equal((await call("/forges", "POST", alice, { ...input, name: "changed" }, key)).status, 409);
    for (const [path, method, body] of [
        [url, "GET"],
        [url, "PATCH", { name: "other" }],
        [url, "DELETE"],
        [w, "GET"],
        [w + "/start", "POST"],
        [w + "/stop", "POST"],
        [w + "/access/editor", "GET"],
    ])
        assert.equal((await call(path, method, bob, body)).status, 404);
    assert.equal((await call(w + "/start", "POST", alice)).status, 409);
    assert.equal((await call("/forges?cursor=bad", "GET", alice)).status, 400);
    assert.equal((await call(url, "PATCH", alice, { name: "renamed" })).status, 200);
    const second = await (
        await call("/forges", "POST", alice, input, { "Idempotency-Key": randomUUID() })
    ).json();
    const firstPage = await (await call("/forges?limit=1", "GET", alice)).json();
    const next = await (await call("/forges?limit=1&cursor=" + firstPage.nextCursor, "GET", alice)).json();
    assert.deepEqual(firstPage.user, (await (await call("/auth/me", "GET", alice)).json()).user);
    assert.equal(next.user, undefined);
    assert.notEqual(firstPage.forges[0].id, next.forges[0].id);
    assert.equal(next.nextCursor, null);
    let fail = true;
    const commands = [],
        prepared = [],
        purged = [];
    const effects = {
        prepare: async (id) => {
            if (fail) throw Error("storage unavailable");
            prepared.push(id);
        },
        publish: async (type, id) => {
            commands.push([type, id]);
        },
        purge: async (id) => {
            purged.push(id);
        },
    };
    async function drain() {
        for (let i = 0; i < 20 && (await runOne(pool, effects)); i++);
    }
    await drain();
    assert.equal((await db.forge.findUniqueOrThrow({ where: { id: forge.id } })).status, "creating");
    fail = false;
    await db.forgeJob.updateMany({
        where: { forge_id: { in: [forge.id, second.forge.id] } },
        data: { available_at: new Date(0) },
    });
    await drain();
    assert.ok(prepared.includes(forge.id));
    // Same source IP, two owners. Exhaust Alice's read budget and keep Bob's available.
    const originalReadLimit = env.READ_LIMIT;
    const originalActionLimit = env.ACTION_LIMIT;
    try {
        env.READ_LIMIT = 1;
        assert.equal((await call(w, "GET", alice)).status, 429);
        const charlie = await account();
        assert.equal((await call("/forges", "GET", charlie)).status, 200);
        // Alice already tried starting while the Forge was being prepared.
        env.ACTION_LIMIT = 1;
        const blocked = await call(w + "/start", "POST", alice);
        assert.equal(blocked.status, 429);
        const retry = Number(blocked.headers.get("retry-after"));
        assert.ok(retry >= 1 && retry <= 60);
        assert.equal(await db.forgeJob.count({ where: { forge_id: forge.id } }), 0);
        assert.equal((await db.workspace.findUniqueOrThrow({ where: { forge_id: forge.id } })).desired_state, "stopped");
    } finally {
        env.READ_LIMIT = originalReadLimit;
        env.ACTION_LIMIT = originalActionLimit;
    }
    for (const r of await Promise.all([call(w + "/start", "POST", alice), call(w + "/start", "POST", alice)]))
        assert.equal(r.status, 202);
    await drain();
    assert.equal(commands.filter(([type]) => type === "START_WORKSPACE").length, 1);
    if (process.env.USER_WORKSPACE_LIMIT === "1")
        assert.equal(
            (await call("/forges/" + second.forge.id + "/workspace/start", "POST", alice)).status,
            429,
        );
    await db.workspace.update({
        where: { forge_id: forge.id },
        data: { status: "ready", last_started_at: new Date() },
    });
    assert.equal((await call(w + "/start", "POST", alice)).status, 200);
    const ready = await (await call(w, "GET", alice)).json();
    assert.ok(ready.editorUrl && ready.previewUrl);
    const html = await (await call(ready.previewUrl, "GET", alice)).text();
    const host = html.match(/action="https:\/\/([^/]+)/)[1];
    const token = html.match(/name="ticket" value="([^"]+)/)[1];
    const headers = { origin: appOrigin, "content-type": "application/x-www-form-urlencoded" };
    assert.equal((await hostCall(host, "/")).status, 401);
    assert.equal(
        (await hostCall(host.slice(8), "/.forgepods/access", "POST", headers, "ticket=" + token)).status,
        403,
    );
    const redeemed = await hostCall(host, "/.forgepods/access", "POST", headers, "ticket=" + token);
    assert.equal(redeemed.status, 303);
    const grant = redeemed.headers["set-cookie"][0].split(";")[0];
    assert.equal(
        (await hostCall(host, "/.forgepods/access", "POST", headers, "ticket=" + token)).status,
        403,
    );
    assert.equal((await hostCall(host.slice(8), "/", "GET", { cookie: grant })).status, 401);
    assert.equal(
        (await hostCall(host, "/", "POST", { cookie: grant, origin: "https://untrusted.example" })).status,
        403,
    );
    assert.equal((await hostCall(host, "/", "GET", { cookie: grant })).status, 502); // No application listening in this simulated workspace.
    const upstream = createServer((req, res) => {
        assert.equal(req.headers.cookie, undefined);
        assert.equal(req.headers.authorization, undefined);
        res.setHeader("set-cookie", "from-preview=1");
        res.end("running student app");
    });
    upstream.on("upgrade", (req, socket) => {
        assert.equal(req.headers.cookie, undefined);
        socket.on("error", () => socket.destroy());
        socket.once("data", (bytes) => socket.end(bytes));
        socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: bad=1\r\n\r\n",
        );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    t.after(() => upstream.close());
    const nativeRequest = http.request;
    const transport = t.mock.method(http, "request", function (options, ...args) {
        if (options?.hostname === "workspace-" + forge.id + ".forgepods.svc") {
            assert.equal(options.port, "3000");
            return nativeRequest(
                { ...options, hostname: "127.0.0.1", port: upstream.address().port },
                ...args,
            );
        }
        return nativeRequest(options, ...args);
    });
    const preview = await hostCall(host, "/index.html", "GET", { cookie: grant, authorization: "test" });
    assert.equal(preview.status, 200);
    assert.equal(preview.data, "running student app");
    assert.equal(preview.headers["set-cookie"], undefined);
    async function websocket(cookie, keepOpen = false) {
        const socket = net.connect(server.address().port, "127.0.0.1");
        await once(socket, "connect");
        socket.write(
            [
                "GET /live HTTP/1.1",
                "Host: " + host,
                "Origin: https://" + host,
                "Connection: Upgrade",
                "Upgrade: websocket",
                "Sec-WebSocket-Key: aGVsbG93b3JsZDAxMjM0NQ==",
                "Sec-WebSocket-Version: 13",
                "Cookie: " + cookie,
                "",
                "",
            ].join("\r\n"),
        );
        const [response] = await once(socket, "data");
        if (keepOpen) return { socket, response: response.toString() };
        socket.destroy();
        return response.toString();
    }
    assert.match(await websocket(""), /401 Rejected/);
    const { socket: openSocket, response: upgraded } = await websocket(grant, true);
    assert.match(upgraded, /101 Switching Protocols/);
    assert.doesNotMatch(upgraded, /set-cookie/i);
    const originalConnectLimit = env.WS_CONNECT_LIMIT;
    try {
        env.WS_CONNECT_LIMIT = 1;
        const rejected = await websocket(grant);
        assert.match(rejected, /429 Rejected/);
        const echoed = once(openSocket, "data", { signal: AbortSignal.timeout(3000) });
        openSocket.write("still connected");
        assert.equal((await echoed)[0].toString(), "still connected");
        assert.match(rejected, /Retry-After: [1-9]\d*/i);
        assert.equal((await hostCall(host, "/index.html", "GET", { cookie: grant })).status, 200);
    } finally {
        openSocket.destroy();
        env.WS_CONNECT_LIMIT = originalConnectLimit;
    }
    transport.mock.restore();
    await db.workspace.update({
        where: { forge_id: forge.id },
        data: { created_at: new Date(0), last_activity_at: new Date(0), last_started_at: new Date(0) },
    });
    await maintain();
    assert.equal((await call(w + "/stop", "POST", alice)).status, 202);
    assert.equal((await call(w + "/start", "POST", alice)).status, 409);
    await drain();
    assert.equal(commands.filter(([type]) => type === "STOP_WORKSPACE").length, 1);
    await db.workspace.update({ where: { forge_id: forge.id }, data: { status: "error" } });
    assert.equal((await call(url, "DELETE", alice)).status, 409);
    assert.equal((await call(w + "/start", "POST", alice)).status, 409);
    assert.equal((await call(w + "/stop", "POST", alice)).status, 202);
    await drain();
    assert.equal((await hostCall(host, "/", "GET", { cookie: grant })).status, 403);
    await db.workspace.update({ where: { forge_id: forge.id }, data: { status: "stopped" } });
    assert.equal((await call(w + "/stop", "POST", alice)).status, 200);
    assert.equal((await call(url, "DELETE", alice)).status, 202);
    assert.equal((await call(url, "DELETE", alice)).status, 202);
    assert.equal((await call(url, "PATCH", alice, { name: "changed" })).status, 409);
    assert.equal((await call(w + "/start", "POST", alice)).status, 409);
    await drain();
    assert.equal(purged.length, 0);
    assert.equal(commands.filter(([type]) => type === "DELETE_WORKSPACE").length, 1);
    await db.workspace.update({ where: { forge_id: forge.id }, data: { status: "stopped" } });
    await db.forgeJob.updateMany({ where: { forge_id: forge.id }, data: { available_at: new Date(0) } });
    await drain();
    assert.deepEqual(purged, [forge.id]);
    assert.equal((await call(url, "GET", alice)).status, 404);
    const logout = await call("/auth/logout", "POST", alice);
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get("set-cookie"), /1970/);
    assert.equal((await call("/auth/me", "GET", alice)).status, 401);
});

test("Delete waits for a template copy already in flight", async t => {
    assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL);
    assert.equal(await db.forge.count(), 0);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const { create, remove } = await import("../dist/modules/forges/forge.service.js");
    const nonce = randomUUID();
    const user = await db.user.create({ data: { username: nonce, email: nonce + "@example.test", password_hash: "fixture" } });
    const template = await db.template.create({ data: { name: "Starter", slug: nonce, language: "js", workspace_image: "test", s3_prefix: "templates/test" } });
    t.after(async () => {
        await db.user.delete({ where: { id: user.id } });
        await db.template.delete({ where: { id: template.id } });
        await pool.end();
        await db.$disconnect();
    });
    const { forge } = await create(user.id, { name: "Test", templateId: template.id }, nonce);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    let purges = 0;
    const effects = {
        prepare: async () => { started.resolve(); await finish.promise; },
        publish: async () => {},
        purge: async () => { if (++purges === 1) throw Error("simulated temporary S3 failure"); },
    };
    const copying = runOne(pool, effects);
    await started.promise;
    try {
        await remove(user.id, forge.id);
        await db.workspace.update({ where: { forge_id: forge.id }, data: { status: "stopped" } });
        await runOne(pool, effects);
        await runOne(pool, effects);
        assert.equal(purges, 0);
    } finally { finish.resolve(); await copying; }
    async function retry() {
        await db.forgeJob.updateMany({ where: { forge_id: forge.id }, data: { available_at: new Date(0) } });
        for (let i = 0; i < 5 && await runOne(pool, effects); i++);
    }
    await retry();
    assert.equal((await db.forge.findUniqueOrThrow({ where: { id: forge.id } })).status, "deleting");
    await retry();
    assert.equal(purges, 2);
    assert.equal(await db.forge.count({ where: { id: forge.id } }), 0);
});
