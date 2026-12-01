import { PrismaClient } from "../../generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import parsedEnv from "../env.js";

const adapter = new PrismaPg({
    connectionString: parsedEnv.DATABASE_URL, max: parsedEnv.DB_POOL_SIZE, connectionTimeoutMillis: 5000
});

const globalForPrisma = global as unknown as { prisma: PrismaClient};

const prismaClient = globalForPrisma.prisma || new PrismaClient({ adapter});

if(parsedEnv.NODE_ENV !== 'production') globalForPrisma.prisma = prismaClient;

export default prismaClient;