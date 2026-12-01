import express, { type RequestHandler } from "express";
import type { IncomingMessage, Server, IncomingHttpHeaders } from "node:http";
import httpProxy from "http-proxy";
import env from "../../config/env.js";
import { HttpError, RateLimitError } from "../../http/common.js";
import { authorize, exchange, resolveSite, touch, type Site } from "./access.js";

const proxy = httpProxy.createProxyServer({ ws: true, prependPath: false, proxyTimeout: 60_000 });
function scrubResponse(headers: IncomingHttpHeaders) {
    for (const key of Object.keys(headers)) {
        if (
            key.startsWith("x-accel-") ||
            ["set-cookie", "clear-site-data", "service-worker-allowed", "alt-svc"].includes(key)
        )
            delete headers[key];
    }
    headers["referrer-policy"] = "no-referrer";
    headers["cache-control"] = "private, no-store";
    headers["x-content-type-options"] = "nosniff";
}
proxy.on("proxyRes", (upstream) => scrubResponse(upstream.headers));
proxy.on("proxyReqWs", (request) => {
    request.prependListener("upgrade", (response) => scrubResponse(response.headers));
    request.prependListener("response", (response) => scrubResponse(response.headers));
});
function target(site: Site) {
    return `http://workspace-${site.id}.${env.KUBERNETES_NAMESPACE}.svc:${site.audience === "editor" ? 8080 : 3000}`;
}
function sanitize(req: IncomingMessage) {
    // Forward application and WebSocket headers only. Never pass dashboard or gateway credentials upstream.
    const allowed =
        /^(?:host|origin|accept(?:-encoding|-language)?|cache-control|pragma|content-(?:type|length)|user-agent|if-(?:none-match|modified-since)|range|sec-websocket-(?:key|version|protocol|extensions)|upgrade|connection)$/;
    for (const key of Object.keys(req.headers)) if (!allowed.test(key)) delete req.headers[key];
}
function checkRequest(req: IncomingMessage, site: Site, websocket = false) {
    if (!req.url?.startsWith("/") || req.url.startsWith("//"))
        throw new HttpError(400, "Invalid workspace path");
    const origin = req.headers.origin;
    if (
        (origin && origin !== "https://" + site.host) ||
        ((!["GET", "HEAD"].includes(req.method ?? "") || websocket) && !origin)
    )
        throw new HttpError(403, "Invalid workspace origin");
    if (site.audience === "preview" && req.headers["service-worker"] === "script")
        throw new HttpError(403, "Preview service workers are disabled");
}
const gateway = express.Router();
gateway.post("/.forgepods/access", express.urlencoded({ extended: false, limit: "2kb" }), exchange);
gateway.use(async (req, res) => {
    const site: Site = res.locals.site;
    checkRequest(req, site);
    await authorize(req, site);
    await touch(site.id);
    sanitize(req);
    proxy.web(req, res, { target: target(site) }, () => {
        if (res.headersSent) res.destroy();
        else
            res.status(502).json({
                error:
                    site.audience === "preview"
                        ? "Start your app on port 3000 to open its preview"
                        : "Editor is unavailable",
            });
    });
});
export const routeWorkspace: RequestHandler = (req, res, next) => {
    const site = resolveSite(req.headers.host);
    if (!site) return next();
    res.locals.site = site;
    gateway(req, res, next);
};
export function handleUpgrades(server: Server) {
    server.on("upgrade", async (req, socket, head) => {
        socket.on("error", () => socket.destroy());
        try {
            const site = resolveSite(req.headers.host);
            if (!site) throw new HttpError(404, "Unknown workspace");
            checkRequest(req, site, true);
            const expires = await authorize(req, site, true);
            await touch(site.id);
            socket.pause();
            let lastTouch = Date.now();
            socket.on("data", () => {
                if (Date.now() - lastTouch > 60_000) {
                    lastTouch = Date.now();
                    void touch(site.id).catch(() => socket.destroy());
                }
            });
            const timer = setTimeout(() => socket.destroy(), Math.max(1, expires - Date.now()));
            const credentials = { headers: { cookie: req.headers.cookie } } as IncomingMessage;
            const recheck = setInterval(() => {
                void authorize(credentials, site).catch(() => socket.destroy());
            }, 60_000);
            socket.once("close", () => {
                clearTimeout(timer);
                clearInterval(recheck);
            });
            sanitize(req);
            proxy.ws(req, socket, head, { target: target(site) }, () => socket.destroy());
        } catch (err) {
            const status = err instanceof HttpError ? err.status : 503;
            const retry = err instanceof RateLimitError ? `Retry-After: ${err.retryAfter}\r\n` : "";
            socket.end(`HTTP/1.1 ${status} Rejected\r\n${retry}Connection: close\r\nContent-Length: 0\r\n\r\n`);
        }
    });
}
