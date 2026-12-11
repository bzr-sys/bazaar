/**
 * Factory functions for REST API handlers.
 *
 * Mirrors the Socket.IO handler-factory pattern: absorbs validation,
 * permission checks, quota checks, and error handling so each handler
 * only contains its unique business logic.
 *
 * Two factories for two auth contexts:
 * - createRestHandler: JWT auth (bazaar-DB controllers)
 * - createSdkHandler: OAuth2 auth (SDK-API controllers with app-DB access)
 */
import type Joi from "joi";
import type { Request, Response, ServerConfig } from "../types/index.ts";
import type { EmailHandler } from "../types/config.ts";
import { requestLimitError } from "../errors/api.ts";
import type { Refusal } from "../utils/watchdog.ts";
import type { EnvType } from "../utils/names.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { AppDbStores } from "../appdb/types.ts";
import type { BlobStore } from "../blob/types.ts";
import type { Result } from "../types/result.ts";
import { toErrorString } from "../errors/validation.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { AppData, PermissionTarget } from "../appdata/index.ts";
import {
  checkBlobStorageQuota,
  checkStorageQuota,
} from "../db/lifecycle/quota.ts";

// ── Types ────────────────────────────────────────────────────────────

type SdkRequest = Request & { appId: string };

type ExpressHandler = (req: Request, res: Response) => Promise<void>;

type RestHandlerFactory = (config: ServerConfig) => ExpressHandler;

// ── Contexts ─────────────────────────────────────────────────────────

/** Context passed to bazaar-DB handler business logic. */
export interface RestContext<T> {
  value: T;
  userId: string;
  config: ServerConfig;
  stores: BazaarStores;
  appData: AppData;
  auditDb?: TableDB;
  email: EmailHandler;
  env: EnvType;
  blobStore: BlobStore;
  req: Request;
  res: Response;
}

/** Context passed to SDK handler business logic. */
export interface SdkContext<T> {
  value: T;
  userId: string;
  appId: string;
  /** Permission-scoped CollectionDB. Filter enforcement is automatic. */
  db: CollectionDB;
  /** Permission-scoped AppDbStores. Filter enforcement is automatic. */
  appStores: AppDbStores;
  blobStore: BlobStore;
  config: ServerConfig;
  req: Request;
  res: Response;
}

// ── Options ──────────────────────────────────────────────────────────

export interface RestHandlerOptions<T> {
  schema?: Joi.ObjectSchema<T>;
  /** Validate from 'body' (default) or 'query'. */
  validateFrom?: "body" | "query";
}

export interface SdkHandlerOptions<T> {
  schema?: Joi.ObjectSchema<T>;
  validateFrom?: "body" | "query";
  permissionType: string;
  permissionTarget:
    PermissionTarget | ((value: T, req: Request) => PermissionTarget);
  getOwnerId?: (value: T, req: Request) => string | undefined;
  checkBlobStorageQuota?: boolean;
  /** Count the form fields and file name against the DB quota */
  checkStorageQuota?: boolean;
}

// ── Result-to-Response helpers ───────────────────────────────────────

/** Answers a call over a rate limit */
export function refuse(res: Response, refusal: Refusal): void {
  res
    .status(429)
    .set("Retry-After", String(refusal.retryAfterSeconds))
    .json(requestLimitError(refusal.message));
}

/**
 * Unwrap a Result, sending a 500 error response if it failed.
 * Returns the value on success, or null (after sending the response) on failure.
 */
export function sendResult<T>(
  res: Response,
  result: Result<T, { message: string }>,
): T | null {
  if (!result.success) {
    res.status(500).json({ message: result.error.message });
    return null;
  }
  return result.value;
}

/**
 * Unwrap a Result whose value may be null, sending a 500 error response if
 * it failed. Returns the value, or undefined (after sending the response).
 */
export function sendNullable<T>(
  res: Response,
  result: Result<T | null, { message: string }>,
): T | null | undefined {
  if (!result.success) {
    res.status(500).json({ message: result.error.message });
    return undefined;
  }
  return result.value;
}

/**
 * Unwrap a Result<T | null>, sending 404 if the value is null or 500 if the result failed.
 * Returns the non-null value on success, or null (after sending the response) on failure/missing.
 */
export function sendResultOr404<T>(
  res: Response,
  result: Result<T | null, { message: string }>,
  notFoundMessage: string = "Not found",
): T | null {
  if (!result.success) {
    res.status(500).json({ message: result.error.message });
    return null;
  }
  if (result.value == null) {
    res.status(404).json({ message: notFoundMessage });
    return null;
  }
  return result.value;
}

// ── Shared validation ────────────────────────────────────────────────

function validateSource<T>(
  schema: Joi.ObjectSchema<T>,
  source: unknown,
  res: Response,
): T | null {
  const { error, value } = schema.validate(source);
  if (error) {
    res.status(400).send({ message: toErrorString(error) });
    return null;
  }
  return value;
}

// ── createRestHandler ────────────────────────────────────────────────

/**
 * Factory for bazaar-DB REST controllers (JWT auth).
 * Absorbs: validation, userId extraction, error catching.
 */
export function createRestHandler<T = void>(
  options: RestHandlerOptions<T>,
  businessLogic: (ctx: RestContext<T>) => Promise<void>,
): RestHandlerFactory {
  return function (config: ServerConfig): ExpressHandler {
    const { stores, appData, auditDb, email, env, blobStore } = config;

    return async (req: Request, res: Response): Promise<void> => {
      const userId = req.user;
      if (userId == null || userId === "") {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      let value: T;
      if (options.schema) {
        const source = options.validateFrom === "query" ? req.query : req.body;
        const validated = validateSource(options.schema, source, res);
        if (validated === null) return;
        value = validated;
      } else {
        value = undefined as T;
      }

      try {
        await businessLogic({
          value,
          userId,
          config,
          stores,
          appData,
          auditDb,
          email,
          env,
          blobStore,
          req,
          res,
        });
      } catch (e) {
        if (!res.headersSent) {
          res.status(500).json({
            message: e instanceof Error ? e.message : "Internal server error",
          });
        }
      }
    };
  };
}

// ── createSdkHandler ─────────────────────────────────────────────────

/**
 * Factory for SDK REST controllers (OAuth2 auth with app-DB access).
 * Absorbs: validation, permission checks, quota checks, error catching.
 */
export function createSdkHandler<T = void>(
  options: SdkHandlerOptions<T>,
  businessLogic: (ctx: SdkContext<T>) => Promise<void>,
): RestHandlerFactory {
  return function (config: ServerConfig): ExpressHandler {
    const { stores, blobStore } = config;

    return async (req: Request, res: Response): Promise<void> => {
      const sdkReq = req as SdkRequest;
      const userId = sdkReq.user;
      const appId = sdkReq.appId;

      if (userId == null || userId === "" || appId == null || appId === "") {
        res.status(401).json({ message: "Unauthorized" });
        return;
      }

      // 1. Validate
      let value: T;
      if (options.schema) {
        const source = options.validateFrom === "query" ? req.query : req.body;
        const validated = validateSource(options.schema, source, res);
        if (validated === null) return;
        value = validated;
      } else {
        value = undefined as T;
      }

      // 2. Resolve ownerId
      const ownerId = options.getOwnerId?.(value, req);

      // 3. Permission check
      const target =
        typeof options.permissionTarget === "function"
          ? options.permissionTarget(value, req)
          : options.permissionTarget;

      const overMonth = config.apiUsage?.checkMonth(userId);
      if (overMonth) {
        refuse(res, overMonth);
        return;
      }

      const request = {
        caller: { type: "rest" } as const,
        userId,
        appId,
        ownerId,
        target,
        type: options.permissionType,
      };
      let appData = await config.appData.openFor(request);
      config.apiUsage?.record(
        userId,
        appId,
        appData.success ? (ownerId ?? userId) : null,
      );
      if (!appData.success) {
        res.status(403).json(appData.error);
        return;
      }

      // 4. Blob storage quota check
      if (options.checkBlobStorageQuota === true) {
        const blobResult = await checkBlobStorageQuota(
          stores,
          userId,
          ownerId,
          {
            bytes: (req as { file?: { size: number } }).file?.size ?? 0,
            appData: config.appData,
          },
        );
        if (!blobResult.success) {
          res.status(413).json(blobResult.error);
          return;
        }
      }

      // 4b. DB storage quota check
      if (options.checkStorageQuota === true) {
        const file = (req as { file?: { originalname?: string } }).file;
        const spaceResult = await checkStorageQuota(stores, userId, ownerId, {
          bytes:
            Buffer.byteLength(JSON.stringify(req.body ?? {})) +
            Buffer.byteLength(file?.originalname ?? ""),
          appData: config.appData,
        });
        if (!spaceResult.success) {
          res.status(413).json(spaceResult.error);
          return;
        }
      }

      // 5. A DB not created yet answers reads with a blank; a write creates
      // it, past the quota checks
      if (appData.value.blank === true && options.permissionType !== "read") {
        appData = await config.appData.openFor({ ...request, create: true });
        if (!appData.success) {
          res.status(403).json(appData.error);
          return;
        }
      }

      try {
        await businessLogic({
          value,
          userId,
          appId,
          db: appData.value.db,
          appStores: appData.value.stores,
          blobStore,
          config,
          req,
          res,
        });
      } catch (e) {
        if (!res.headersSent) {
          res.status(500).json({
            message: e instanceof Error ? e.message : "Internal server error",
          });
        }
      }
    };
  };
}
