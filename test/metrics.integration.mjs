import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import app from "../dist/app.js";
import { serveMetrics } from "../dist/metrics-server.js";

test("metrics use a separate port and never expose raw URLs", async (t) => {
    const api = app.listen(0, "127.0.0.1");
    const metrics = serveMetrics(0);
    t.after(() => { api.close(); metrics.close(); });
    await Promise.all([once(api, "listening"), once(metrics, "listening")]);

    const url = "http://127.0.0.1:" + api.address().port;
    await fetch(url + "/private-id?token=private-token");
    assert.equal((await fetch(url + "/metrics")).status, 404);
    const response = await fetch("http://127.0.0.1:" + metrics.address().port + "/metrics");
    const body = await response.text();
    assert.match(body, /forgepods_http_requests_total.*unmatched.*404.* 2/);
    assert.match(body, /forgepods_http_in_flight 0/);
    assert.doesNotMatch(body, /private-id|private-token/);
});
