import db from "../../config/database/prismaClient.js";
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import env from "../../config/env.js";
import { createUser, findCredentials, findPublicUser } from "./auth.repository.js";
import type { Login, Registration } from "./auth.schema.js";

export const sessionLifetimeMs = 24 * 60 * 60 * 1000;

function deriveKey(password: string, salt: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, key) => {
            if (err) reject(err);
            else resolve(key);
        });
    });
}

export async function hashPassword(password: string) {
    const salt = randomBytes(16).toString("hex");
    const key = await deriveKey(password, salt);
    return `scrypt-v1:${salt}:${key.toString("hex")}`;
}

export async function register({ username, email, password }: Registration) {
    return createUser(username, email, await hashPassword(password));
}

function signature(payload: string) {
    return createHmac("sha256", env.SESSION_SECRET).update(payload).digest("hex");
}

export async function login({ email, password }: Login) {
    const user = await findCredentials(email);
    const match = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(user?.password_hash ?? "");
    // Perform the same expensive password check for unknown accounts.
    const key = await deriveKey(password, match?.[1] ?? "0".repeat(32));
    const valid = timingSafeEqual(key, Buffer.from(match?.[2] ?? "0".repeat(128), "hex"));
    if (!user || !match || !valid) return null;

    if (!user.email_verified) return false;
    const payload = `${user.id}.${Date.now() + sessionLifetimeMs}.${randomBytes(16).toString("hex")}.${user.session_version}`;
    return `${payload}.${signature(payload)}`;
}

export const sessionDigest = (token: string) => createHash("sha256").update(token).digest("hex");

export function verifiedSession(token: string) {
    // Pre-existing signed sessions have no nonce.
    const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.(\d{13})(?:\.[a-f0-9]{32}(?:\.(\d{1,10}))?)?\.([a-f0-9]{64})$/.exec(token);
    if (!match) return null;
    const [, id, expires, version, mac] = match;
    if (!id || !mac || Number(expires) <= Date.now()) return null;
    const expected = signature(token.slice(0, token.lastIndexOf(".")));
    if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(mac, "hex"))) return null;
    return { id, version: Number(version ?? 0), end: new Date(Number(expires)), digest: sessionDigest(token) };
}

export async function getSessionUser(token: string) {
    const session = verifiedSession(token);
    if (!session || await db.revokedSession.findUnique({ where: { digest: session.digest } })) return null;
    return findPublicUser(session.id, session.version);
}

export async function revoke(token: string) {
    const session = verifiedSession(token);
    if (session) await db.revokedSession.upsert({ where: { digest: session.digest }, update: {},
        create: { digest: session.digest, expires_at: session.end } });
}
