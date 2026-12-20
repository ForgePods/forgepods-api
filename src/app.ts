import { inFlight, latency, requests } from "./metrics.js";
import { log } from "./logger.js";
import express from "express";
import env, { appOrigin } from "./config/env.js";
import prisma from "./config/database/prismaClient.js";
import { accountLimit, browserGuard, errors, requireUser } from "./http/common.js";
import { admin } from "./modules/admin/admin.route.js";
import authRoutes from "./modules/auth/auth.route.js";
import { templates } from "./modules/templates/templates.route.js";
import { forges } from "./modules/forges/forge.route.js";
import { routeWorkspace } from "./modules/access/gateway.js";

const app: express.Express = express();
app.disable("x-powered-by");
app.set("trust proxy", env.TRUST_PROXY_HOPS);
app.use(routeWorkspace);
app.get("/health", (_req, res) => res.json({ message: `Server healthy on PORT: ${env.PORT}` }));
app.get("/ready", async (_req, res) => {
    try {
        await prisma.$queryRaw`SELECT email_verified FROM "User", "ForgeJob" LIMIT 0`;
        res.json({ ready: true });
    } catch {
        res.status(503).json({ ready: false });
    }
});
app.use((req, res, next) => {
    if (env.NODE_ENV === "production" && req.headers.host !== new URL(appOrigin).host)
        return res.sendStatus(404);
    next();
});
// Skip successful reads (especially dashboard polling). Never log URLs or bodies.
app.use((req, res, next) => {
    const started = Date.now();
    inFlight.inc();
    res.once("close", () => inFlight.dec());
    res.once("finish", () => {
        const status = res.statusCode;
        // Only registered route patterns, never IDs or query strings.
        const route = req.route ? req.baseUrl.toLowerCase() + req.route.path : "unmatched";
        requests.inc({ method: req.method, route, status });
        latency.observe((Date.now() - started) / 1000);
        if (req.method === "GET" && status < 400) return;
        const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
        log[level]({
            method: req.method,
            route: req.route?.path,
            status,
            durationMs: Date.now() - started,
            errorType: res.locals.errorType,
            forgeId: res.locals.forgeId,
        }, "API request");
    });
    next();
});
app.use(browserGuard, express.json({ limit: "16kb" }));
app.use("/auth/admin", requireUser, admin);
app.use("/auth", authRoutes);
app.use("/templates", requireUser, accountLimit("READ_LIMIT"), templates);
app.use("/forges", requireUser, forges);
app.use(errors);
export default app;
