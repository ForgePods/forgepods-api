import express, { type Express } from "express";
import parsedEnv from "./config/env.js";

import authRoutes from "./modules/auth/auth.route.js";

const app: Express = express();

app.use("/auth", authRoutes);

app.get('/health',(_req,res)=>{
    return res.json({
        message: `Server healthy on PORT: ${parsedEnv.PORT}`
    });
});

export default app;
