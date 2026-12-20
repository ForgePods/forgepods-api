import { accountLimit } from "../../http/common.js";
import { Router } from "express";
import { z } from "zod";
import { owned } from "./forge.repository.js";
import * as service from "./forge.service.js";
import { transition, workspaceView } from "../workspaces/workspace.service.js";
import { launch } from "../access/access.js";

export const forges: Router = Router();
forges.post("/", accountLimit("ACTION_LIMIT"), async (req, res) => {
    const input = service.createInput.parse(req.body);
    const key = z
        .string()
        .regex(/^[a-zA-Z0-9_-]{1,128}$/)
        .parse(req.get("Idempotency-Key"));
    const result = await service.create(res.locals.user.id, input, key);
    res.location("/forges/" + result.forge.id)
        .status(result.created ? 201 : 200)
        .json({ forge: result.forge });
});
forges.get("/", accountLimit("READ_LIMIT"), async (req, res) => {
    const { cursor, limit } = z
        .strictObject({
            cursor: z.string().max(256).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(25),
        })
        .parse(req.query);
    const page = await service.list(res.locals.user.id, limit, cursor);
    res.json(cursor ? page : { ...page, user: res.locals.user, admin: res.locals.admin || undefined });
});
forges.get("/:id", accountLimit("READ_LIMIT"), async (req, res) => res.json({ forge: await owned(res.locals.user.id, z.uuid().parse(req.params.id)) }));
forges.patch("/:id", accountLimit("ACTION_LIMIT"), async (req, res) => {
    const { name } = z.strictObject({ name: service.name }).parse(req.body);
    res.json({ forge: await service.rename(res.locals.user.id, z.uuid().parse(req.params.id), name) });
});
forges.delete("/:id", accountLimit("ACTION_LIMIT"), async (req, res) => {
    await service.remove(res.locals.user.id, z.uuid().parse(req.params.id));
    res.status(202).json({ status: "deleting" });
});
forges.get("/:id/workspace", accountLimit("READ_LIMIT"), async (req, res) =>
    res.json(workspaceView(await owned(res.locals.user.id, z.uuid().parse(req.params.id)))),
);
for (const action of ["start", "stop"] as const) {
    forges.post(`/:id/workspace/${action}`, accountLimit("ACTION_LIMIT", action), async (req, res) => {
        res.locals.forgeId = z.uuid().parse(req.params.id);
        const workspace = await transition(res.locals.user.id, res.locals.forgeId, action === "start");
        res.status(workspace.status === (action === "start" ? "ready" : "stopped") ? 200 : 202).json(
            workspace,
        );
    });
}
forges.get("/:id/workspace/access/:audience", accountLimit("ACCESS_LIMIT"), launch);
