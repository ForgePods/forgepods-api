import express from "express";
import env, { appOrigin } from "./config/env.js";
import prisma from "./config/database/prismaClient.js";
import { accountLimit, browserGuard, errors, requireUser } from "./http/common.js";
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
        await prisma.$queryRaw`SELECT 1 FROM "ForgeJob" LIMIT 1`;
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
app.use(browserGuard, express.json({ limit: "16kb" }));
app.use("/auth", authRoutes);
app.use("/templates", requireUser, accountLimit("READ_LIMIT"), templates);
app.use("/forges", requireUser, forges);
app.use(errors);
export default app;
