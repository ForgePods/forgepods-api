import { report, flushReports } from "./sentry.js";
import { serveMetrics } from "./metrics-server.js";
import { log, errorType } from "./logger.js";
import app from "./app.js";
import env from "./config/env.js";
import db from "./config/database/prismaClient.js";
import { handleUpgrades } from "./modules/access/gateway.js";

try {
    await db.$connect();
} catch (error) {
    log.fatal({ errorType: errorType(error) }, "Database connection failed");
    report(error);
    await flushReports();
    process.exit(1);
}
const server = app.listen(env.PORT, () => log.info({ port: env.PORT }, "API listening"));
handleUpgrades(server);
const metrics = serveMetrics(env.METRICS_PORT);
for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
        metrics?.close();
        server.close(() => {
            void db.$disconnect();
        });
        setTimeout(() => process.exit(0), 30_000).unref();
    });
