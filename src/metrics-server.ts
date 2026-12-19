import { createServer } from "node:http";
import { register } from "@prometheus-io/client";

export function serveMetrics(port?: number) {
    if (port === undefined) return;
    return createServer(async (req, res) => {
        if (req.url !== "/metrics") return res.writeHead(404).end();
        try {
            res.setHeader("Content-Type", register.contentType);
            res.end(await register.metrics());
        } catch {
            res.writeHead(503).end();
        }
    }).listen(port);
}
