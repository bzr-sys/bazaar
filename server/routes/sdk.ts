import express from "express";
import multer from "multer";
import type OAuth2Server from "@node-oauth/oauth2-server";
import type { ServerConfig } from "../types/index.ts";
import {
  authenticateFileRequest,
  authenticateSdkRequest,
} from "../middleware/sdk-auth.ts";
import { uploadFile, replaceFile, downloadFile } from "../controllers/files.ts";
import { auditMiddleware } from "../middleware/audit.ts";
import { uploadErrorsAre400 } from "../middleware/error.ts";
import { ErrorTypes } from "../errors/api.ts";
import { refuse } from "../controllers/handler-factory.ts";
import { rateLimitNames } from "../limits/constants.ts";

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
});

/**
 * SDK-facing REST router mounted at /sdk-api/v1.
 * Uses OAuth2 token auth (same as Socket.IO).
 */
export const sdkRouter = (
  config: ServerConfig,
  oauth2Server: OAuth2Server,
): express.Router => {
  const router = express.Router();
  router.use(auditMiddleware(config, "sdk-rest"));
  const auth = authenticateSdkRequest(config, oauth2Server);
  // After auth, before the body is read
  const limit =
    (name: string): express.RequestHandler =>
    (req, res, next) => {
      const { user, appId } = req as unknown as { user: string; appId: string };
      const refusal = config.watchdog.inc(name, user, appId);
      if (refusal) {
        refuse(res, refusal);
        return;
      }
      next();
    };

  // Files endpoints
  router.post(
    "/files",
    auth,
    limit(rateLimitNames.upload),
    uploadErrorsAre400(upload.single("file")),
    uploadFile(config),
  );
  router.put(
    "/files/:fileId",
    auth,
    limit(rateLimitNames.replace),
    uploadErrorsAre400(upload.single("file")),
    replaceFile(config),
  );
  router.get(
    "/files/:fileId",
    authenticateFileRequest(config, oauth2Server),
    limit(rateLimitNames.download),
    downloadFile(config),
  );

  // Handle multer file-size errors with a clear JSON response
  router.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({
          type: ErrorTypes.BadRequest,
          message: "File too large. Maximum size is 10 MB",
        });
        return;
      }
      next(err);
    },
  );

  return router;
};
