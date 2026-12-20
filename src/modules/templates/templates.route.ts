import { Router } from "express";
import prisma from "../../config/database/prismaClient.js";

export const templateFields = {
    id: true,
    slug: true,
    name: true,
    description: true,
    language: true,
} as const;

async function loadCatalog() {
    return prisma.template.findMany({
        where: { is_active: true },
        select: templateFields,
        orderBy: { slug: "asc" },
    });
}

// Only active, public template fields are shared across authenticated users.
let catalog: ReturnType<typeof loadCatalog> | undefined;
let expiresAt = 0;
export const templates: Router = Router().get("/", async (_req, res) => {
    if (!catalog || Date.now() >= expiresAt) {
        expiresAt = Infinity;
        catalog = loadCatalog();
        catalog.then(
            () => { expiresAt = Date.now() + 30_000; },
            () => { catalog = undefined; },
        );
    }
    res.json({ templates: await catalog });
});
