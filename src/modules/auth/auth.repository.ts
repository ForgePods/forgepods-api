import prisma from "../../config/database/prismaClient.js";
import { Prisma } from "../../generated/prisma/client.js";

const publicFields = { id: true, username: true, email: true } as const;

export async function createUser(username: string, email: string, passwordHash: string) {
    try {
        return await prisma.user.create({
            data: { username, email, password_hash: passwordHash },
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
    return prisma.user.findUnique({ where: { email }, select: { id: true, password_hash: true, session_version: true } });
}

export function findPublicUser(id: string, session_version: number) {
    return prisma.user.findUnique({ where: { id, session_version }, select: { ...publicFields, outfit: true } });
}

export async function updatePlayer(id: string, data: { username?: string; outfit?: string }) {
    try {
        return await prisma.user.update({ where: { id }, data, select: { ...publicFields, outfit: true } });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
        throw error;
    }
}
