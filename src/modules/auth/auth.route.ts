import express from "express";
import * as controller from "./auth.controller.js";

const router: express.Router = express.Router();
router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
router.post("/register", express.json(), controller.register);
router.post("/login", express.json(), controller.login);
router.get("/me", controller.me);
export default router;
