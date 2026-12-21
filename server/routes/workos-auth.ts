import type { ServerConfig } from "../types/index.ts";
import express from "express";
import { authenticate } from "../middleware/auth.ts";
import { envType } from "../utils/names.ts";
import {
  initiateAuth,
  handleCallback,
  completeProfile,
  devLogin,
} from "../controllers/workos-auth.ts";
import { checkHandle, logout } from "../controllers/login.ts";

export const workosAuthRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();

  // Auth config endpoint — tells the frontend which auth method to use
  // "none": neither WorkOS nor a dev login usable without the secret header
  const openDevLogin =
    config.env !== envType.prod && config.devLoginSecret === undefined;
  router.get("/config", (_req, res) => {
    res.json({
      method: config.workos ? "workos" : openDevLogin ? "dev" : "none",
    });
  });

  // WorkOS AuthKit routes (production only)
  if (config.workos) {
    router.get("/workos", initiateAuth(config));
    router.post("/callback", handleCallback(config));
  }

  // Profile completion (requires auth)
  router.post(
    "/complete-profile",
    authenticate(config, { allowIncompleteProfile: true }),
    completeProfile(config),
  );
  router.post("/check-handle", checkHandle(config));
  router.post(
    "/logout",
    authenticate(config, { allowIncompleteProfile: true }),
    logout(config),
  );

  // Dev login (non-production, or anywhere a secret is configured)
  if (config.env !== envType.prod || config.devLoginSecret !== undefined) {
    router.post("/dev-login", devLogin(config));
  }

  return router;
};
