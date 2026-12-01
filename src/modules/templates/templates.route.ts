import { Router } from "express";
import prisma from "../../config/database/prismaClient.js";

export const templateFields = {
    id: true,
    slug: true,
    name: true,
    description: true,
    language: true,
} as const;
export const templates: Router = Router().get("/", async (_req, res) => {
    const items = await prisma.template.findMany({
        where: { is_active: true },
        select: templateFields,
        orderBy: { slug: "asc" },
    });
    res.json({ templates: items });
});
