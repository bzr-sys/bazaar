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
import { initiateOidc, oidcCallback } from "../controllers/oidc-auth.ts";
import { initiatePeerLogin, peerCallback } from "../peer/login.ts";
import { federates } from "../peer/registry.ts";

export const workosAuthRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();

  // Auth config endpoint — tells the frontend which auth method to use
  // "none": neither WorkOS nor a dev login usable without the secret header
  const openDevLogin =
    config.env !== envType.prod && config.devLoginSecret === undefined;
  router.get("/config", async (_req, res) => {
    res.json({
      // Logins of the peers' users too (peer/login.ts)
      ...((await federates(config)) && { peers: true }),
      method: config.workos
        ? "workos"
        : config.oidc
          ? "oidc"
          : openDevLogin
            ? "dev"
            : "none",
    });
  });

  // A peer's user: the dashboard names the peer it sent them to
  if (config.acceptsPeer != null) {
    router.get("/peer", initiatePeerLogin(config));
    router.post("/peer", initiatePeerLogin(config));
    router.post("/callback", (req, res, next) => {
      if ((req.body as { peer?: unknown } | undefined)?.peer == null) {
        next();
        return;
      }
      void peerCallback(config)(req, res).catch(next);
    });
  }

  // WorkOS AuthKit routes (production only)
  if (config.workos) {
    router.get("/workos", initiateAuth(config));
    router.post("/callback", handleCallback(config));
  }
  // Or an OpenID Connect provider's
  if (config.oidc) {
    router.get("/oidc", initiateOidc(config));
    router.post("/callback", oidcCallback(config));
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
