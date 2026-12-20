import { randomUUID } from "node:crypto";
import prisma from "../../config/database/prismaClient.js";
import { Prisma } from "../../generated/prisma/client.js";

const publicFields = { id: true, username: true, email: true } as const;

export async function createUser(username: string, email: string, passwordHash: string) {
    try {
        return await prisma.user.create({
            data: {
                username, email, password_hash: passwordHash,
                recovery: { create: {
                    challenge: randomUUID(), verification: true,
                    expires_at: new Date(Date.now() + 20 * 60_000), available_at: new Date(),
                } },
            },
            select: publicFields,
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return null;
        }
        throw error;
    }
}

export function findCredentials(email: string) {
    return prisma.user.findUnique({ where: { email, suspended: false }, select: { id: true, email_verified: true, password_hash: true, session_version: true } });
}

export function findPublicUser(id: string, session_version: number) {
    return prisma.user.findUnique({ where: { id, session_version, email_verified: true, suspended: false }, select: { ...publicFields, is_admin: true, outfit: true } });
}

export async function updatePlayer(id: string, data: { username?: string; outfit?: string }) {
    try {
        return await prisma.user.update({ where: { id }, data, select: { ...publicFields, outfit: true } });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
        throw error;
    }
}
