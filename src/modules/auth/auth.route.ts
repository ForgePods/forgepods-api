import express from "express";
import { forgotPassword, resetPassword, verifyEmail, resendVerification } from "./recovery.js";
import * as controller from "./auth.controller.js";

import { accountLimit, limitAuth, requireUser } from "../../http/common.js";

const router: express.Router = express.Router();
router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
router.post("/register", limitAuth, controller.register);
router.post("/forgot-password", limitAuth, forgotPassword);
router.post("/reset-password", limitAuth, resetPassword);
router.post("/verify-email", limitAuth, verifyEmail);
router.post("/resend-verification", limitAuth, resendVerification);
router.post("/login", limitAuth, controller.login);
router.get("/me", requireUser, accountLimit("READ_LIMIT"), controller.me);
router.patch("/me", requireUser, accountLimit("ACTION_LIMIT"), controller.patchMe);
router.post("/logout", controller.logout);
export default router;
