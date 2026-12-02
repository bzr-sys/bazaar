import type { Request, Response, NextFunction } from "../types/index.ts";
import type { RequestHandler } from "express";
import { httpLogger } from "../logger.ts";
import { errorReporter } from "../metrics.ts";

const reportError = errorReporter("http");

/**
 * A multer middleware whose errors are the client's: multer's own (a wrong
 * field name, too many parts) and its form parser's (a malformed body) answer
 * 400, as they carry no status. Routes still answer a file too large first.
 */
export const uploadErrorsAre400 =
  (upload: RequestHandler): RequestHandler =>
  (req, res, next) => {
    void upload(req, res, (err?: unknown) => {
      if (err instanceof Error && !("status" in err)) {
        Object.assign(err, { status: 400 });
      }
      next(err);
    });
  };

/**
 * Error handling middleware
 *
 * Express 5 natively catches errors from async route handlers and passes
 * them to this error handling middleware.
 */

export const errorHandler = () => {
  return (err: Error, req: Request, res: Response, _next: NextFunction) => {
    // The client's fault, and anyone can send it: a body that doesn't parse or
    // is too large, a malformed URL
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      httpLogger.info({ err }, "Bad request");
      res.status(status).json({
        message:
          status === 413 ? "The request is too large" : "Invalid request",
      });
      return;
    }

    reportError(err.message || "", err);

    res.status(500).json({
      message: "Something unexpected happened",
    });
  };
};
