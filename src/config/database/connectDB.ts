import { log, errorType } from "../../logger.js";
import prismaClient from "./prismaClient.js";

export default async function connectDB(){
    try{
        await prismaClient.$connect();
        log.info("Database connected successfully");
    } catch (error) {
        log.fatal({ errorType: errorType(error) }, "Database connection failed");
        process.exit(1);
    }
};

process.on("SIGINT",async ()=>{
    await prismaClient.$disconnect();
    log.info("Database disconnected");
});

process.on("SIGTERM",async ()=>{
    await prismaClient.$disconnect();
    log.info("Database disconnected");
});