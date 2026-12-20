import assert from "node:assert/strict";
import test from "node:test";

test("catalog shares pending reads, expires after 30 seconds and retries failures", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000 });
    let queries = 0;
    globalThis.prisma = { template: { async findMany() {
        if (++queries === 2) throw new Error("offline");
        return [{ name: "Starter " + queries }];
    } } };
    const { templates } = await import("../dist/modules/templates/templates.route.js");
    delete globalThis.prisma;
    const read = () => new Promise((resolve, reject) => {
        templates({ method: "GET", url: "/" }, { json: resolve }, reject);
    });
    const [first, concurrent] = await Promise.all([read(), read()]);
    assert.deepEqual(first, { templates: [{ name: "Starter 1" }] });
    assert.deepEqual(concurrent, first);
    t.mock.timers.tick(29_999);
    assert.deepEqual(await read(), first);
    assert.equal(queries, 1);
    t.mock.timers.tick(1);
    await assert.rejects(read(), /offline/);
    assert.deepEqual(await read(), { templates: [{ name: "Starter 3" }] });
});
