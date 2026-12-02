import type { ServerConfig } from "../types/index.ts";
import express from "express";
import { checkHandle } from "../controllers/login.ts";

export const loginRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.post("/check-handle", checkHandle(config));
  return router;
};
