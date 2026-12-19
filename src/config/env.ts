import "dotenv/config";
import { z } from "zod";

const positive = z.coerce.number().int().positive();
const domain = z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]+$/);
export const envSchema = z.object({
    METRICS_PORT: positive.max(65535).optional(),
    PORT: positive.max(65535),
    NODE_ENV: z.enum(["development", "production"]),
    DATABASE_URL: z.string().min(1),
    SESSION_SECRET: z.string().min(32),
    APP_ORIGIN: z.url().optional(),
    WORKSPACE_BASE_DOMAIN: domain.default("workspaces.localhost"),
    KUBERNETES_NAMESPACE: z
        .string()
        .regex(/^[a-z0-9-]+$/)
        .default("forgepods"),
    RABBITMQ_URL: z.preprocess((value) => (value === "" ? undefined : value), z.url().optional()),
    WORKSPACE_S3_BUCKET: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().min(1).optional(),
    ),
    RECOVERY_EMAIL_FROM: z.preprocess(v => v === "" ? undefined : v, z.email().optional()),
    AWS_REGION: z.string().min(1).optional(),
    USER_WORKSPACE_LIMIT: positive.default(2),
    TOTAL_WORKSPACE_LIMIT: positive.default(100),
    READ_LIMIT: positive.max(1000000).default(360),
    ACTION_LIMIT: positive.max(1000000).default(30),
    ACCESS_LIMIT: positive.max(1000000).default(60),
    WS_CONNECT_LIMIT: positive.max(1000000).default(120),
    AUTH_IP_LIMIT: positive.default(120),
    USER_FORGE_LIMIT: positive.default(100),
    IDLE_MINUTES: positive.min(5).default(60),
    DB_POOL_SIZE: positive.min(2).default(10),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
});
const env = envSchema.parse(process.env);
export const appOrigin = env.APP_ORIGIN ?? `http://localhost:${env.PORT}`;
const url = new URL(appOrigin);
if (url.origin !== appOrigin || (env.NODE_ENV === "production" && url.protocol !== "https:")) {
    throw new Error("APP_ORIGIN must be an exact origin and use HTTPS in production");
}
if (url.hostname.endsWith("." + env.WORKSPACE_BASE_DOMAIN))
    throw new Error("Use separate dashboard and workspace hosts");
export default env;
