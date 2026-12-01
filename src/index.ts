import app from "./app.js";
import env from "./config/env.js";
import db from "./config/database/prismaClient.js";
import { handleUpgrades } from "./modules/access/gateway.js";

await db.$connect();
const server = app.listen(env.PORT, () => console.log("API listening on port", env.PORT));
handleUpgrades(server);
for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
        server.close(() => {
            void db.$disconnect();
        });
        setTimeout(() => process.exit(0), 30_000).unref();
    });
