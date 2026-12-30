import { createHash } from "node:crypto";
import { uuidv7 } from "uuidv7";
import { collectionNames, getDbName } from "../db/names.ts";
import { rateLimitNames } from "../limits/constants.ts";
import { createSdkHandler, refuse } from "./handler-factory.ts";
import { dbErrorToApiError, ErrorTypes } from "../errors/api.ts";
import { safeTry } from "../utils/safe-try.ts";
import type { Response } from "../types/index.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { fileMetadataSchema } from "../api/files.ts";

const fileNotFound = {
  type: ErrorTypes.FileDoesNotExist,
  message: "File not found",
};
/** Answers a failed look-up of a file: refused, or not there. */
function refuseFile(res: Response, result: Result<unknown, DbError>) {
  if (result.success) {
    res.status(404).json(fileNotFound);
    return;
  }
  const error = dbErrorToApiError(result.error);
  res.status(error.type === ErrorTypes.NoPermission ? 403 : 500).json(error);
}

const noFile = { type: ErrorTypes.BadRequest, message: "No file provided" };

/** Longest `path` a file can have (characters) */
export const MAX_PATH_LENGTH = 1024;

/** The `metadata` form field: a JSON object. Undefined without one. */
function parseMetadata(
  raw: unknown,
):
  | { metadata?: Record<string, unknown>; error?: undefined }
  | { error: string } {
  if (raw == null || raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return { error: "metadata must be JSON" };
  }
  const { error, value } = fileMetadataSchema.validate(parsed);
  if (error) return { error: `metadata: ${error.message}` };
  return { metadata: value as Record<string, unknown> };
}

/** How long a browser keeps using a file got through its URL (seconds) */
const URL_MAX_AGE = 60;

const BODY_CHUNK = 64 * 1024;

/**
 * Writes a body in chunks, each when the client takes it, and answers the bytes
 * written. A client that stops reading stops it: a `<video>` asks for the rest
 * of the file and hangs up to seek. Only the socket's buffers can overcount.
 */
async function sendBody(res: Response, body: Buffer): Promise<number> {
  let sent = 0;
  while (sent < body.length && !res.destroyed) {
    const chunk = body.subarray(sent, sent + BODY_CHUNK);
    sent += chunk.length;
    if (!res.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off("drain", done);
          res.off("close", done);
          resolve();
        };
        res.once("drain", done);
        res.once("close", done);
      });
    }
  }
  res.end();
  return sent;
}

export const uploadFile = createSdkHandler(
  {
    permissionType: "insert",
    permissionTarget: { collectionName: collectionNames.files },
    getOwnerId: (_v, req) => (req.body?.ownerId as string) || undefined,
    checkBlobStorageQuota: true,
    checkStorageQuota: true,
  },
  async ({ userId, appId, blobStore, appStores, req, res }) => {
    const file = (req as unknown as { file?: Express.Multer.File }).file;
    if (!file) {
      res.status(400).json(noFile);
      return;
    }

    const rawPath: unknown = req.body?.path;
    if (
      rawPath != null &&
      (typeof rawPath !== "string" || rawPath.length > MAX_PATH_LENGTH)
    ) {
      res.status(400).json({
        type: ErrorTypes.BadRequest,
        message: `path must be a string of at most ${MAX_PATH_LENGTH} characters`,
      });
      return;
    }

    const parsed = parseMetadata(req.body?.metadata);
    if (parsed.error !== undefined) {
      res
        .status(400)
        .json({ type: ErrorTypes.BadRequest, message: parsed.error });
      return;
    }

    let path = rawPath ?? "";
    if (path !== "" && !path.endsWith("/")) path += "/";

    const ownerId = (req.body?.ownerId as string) || undefined;
    const fileId = uuidv7();
    const dbName = getDbName(ownerId ?? userId, appId);
    const blobKey = `${dbName}/${fileId}`;

    const fileRecord = {
      id: fileId,
      filename: file.originalname,
      contentType: file.mimetype,
      size: file.size,
      path,
      createdAt: new Date().toISOString(),
      createdBy: userId,
    };

    await blobStore.put(blobKey, file.buffer, file.mimetype, fileRecord);

    const record =
      parsed.metadata === undefined
        ? fileRecord
        : { ...fileRecord, metadata: parsed.metadata };

    // Scoped store enforces permission filter on insert
    const insertResult = await appStores.files.insert(record);
    if (!insertResult.success) {
      await blobStore.delete(blobKey);
      const error = dbErrorToApiError(
        insertResult.error,
        "Error uploading file",
      );
      if (error.type === ErrorTypes.NoPermission) {
        res.status(403).json(error);
        return;
      }
      res.status(500).json({
        type: ErrorTypes.Unspecified,
        message: "Failed to save file metadata",
      });
      return;
    }

    res.status(201).json({ data: record });
  },
);

export const replaceFile = createSdkHandler(
  {
    permissionType: "update",
    permissionTarget: { collectionName: collectionNames.files },
    getOwnerId: (_v, req) => (req.body?.ownerId as string) || undefined,
    checkBlobStorageQuota: true,
  },
  async ({ userId, appId, blobStore, appStores, req, res }) => {
    const file = (req as unknown as { file?: Express.Multer.File }).file;
    if (!file) {
      res.status(400).json(noFile);
      return;
    }

    const fileId = req.params.fileId!;

    // Scoped store enforces permission filter on getById
    const existing = await appStores.files.getById(fileId);
    if (!existing.success || !existing.value) {
      refuseFile(res, existing);
      return;
    }

    const ownerId = (req.body?.ownerId as string) || undefined;
    const dbName = getDbName(ownerId ?? userId, appId);
    const blobKey = `${dbName}/${fileId}`;

    const updatedRecord = {
      ...existing.value,
      id: fileId,
      contentType: file.mimetype,
      size: file.size,
    };
    // Before the blob: the scoped store can refuse, and an old blob is gone
    const updateResult = await appStores.files.update(updatedRecord);
    if (!updateResult.success) {
      const error = dbErrorToApiError(
        updateResult.error,
        "Error updating file",
      );
      res
        .status(error.type === ErrorTypes.NoPermission ? 403 : 500)
        .json(error);
      return;
    }

    // The record without `metadata`, as on upload
    const { metadata: _metadata, ...meta } = updatedRecord as Record<
      string,
      unknown
    >;
    const [putError] = await safeTry(
      blobStore.put(blobKey, file.buffer, file.mimetype, meta),
    );
    if (putError) {
      await appStores.files.update({ ...existing.value, id: fileId });
      throw putError;
    }

    res.status(200).json({ data: updatedRecord });
  },
);

export const downloadFile = createSdkHandler(
  {
    permissionType: "read",
    permissionTarget: { collectionName: collectionNames.files },
    getOwnerId: (_v, req) => (req.query?.ownerId as string) || undefined,
  },
  async ({ userId, appId, blobStore, appStores, config, req, res }) => {
    const fileId = req.params.fileId!;
    const ownerId = (req.query?.ownerId as string) || undefined;

    // Scoped store enforces permission filter on getById
    const fileResult = await appStores.files.getById(fileId);
    if (!fileResult.success || !fileResult.value) {
      refuseFile(res, fileResult);
      return;
    }

    // Before the blob is read: a refused download costs nothing
    const size = (fileResult.value.size as number | undefined) ?? 0;
    const overMonth = await config.bytesServed?.checkMonth(userId, size);
    if (overMonth) {
      refuse(res, overMonth);
      return;
    }
    // Downloads running at once can't pass the hourly limit together
    const refusal = config.watchdog.inc(
      rateLimitNames.downloadBytes,
      userId,
      appId,
      size,
    );
    if (refusal) {
      refuse(res, refusal);
      return;
    }

    let sent = 0;
    try {
      const dbName = getDbName(ownerId ?? userId, appId);
      const blobKey = `${dbName}/${fileId}`;

      const blob = await blobStore.get(blobKey);
      if (!blob) {
        res.status(404).json({
          type: ErrorTypes.FileDoesNotExist,
          message: "File data not found",
        });
        return;
      }

      const filename = (fileResult.value.filename as string) || "download";
      res.setHeader("Content-Type", blob.contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(filename)}"`,
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      // A fetch with a header wants what's there now (download after replace);
      // its URL is the same for every user
      res.setHeader(
        "Cache-Control",
        req.headers.authorization == null
          ? `private, max-age=${URL_MAX_AGE}`
          : "private, no-cache",
      );
      // Of the whole file, also on a part: parts of two versions don't mix
      const etag = `"${createHash("sha1").update(blob.data).digest("base64url")}"`;
      res.setHeader("ETag", etag);
      res.setHeader("Accept-Ranges", "bytes");

      // send answers a matching If-None-Match with 304, and HEAD, without a body
      if (req.method === "HEAD" || req.fresh) {
        res.send(blob.data);
        return;
      }

      const length = blob.data.length;
      const ifRange = req.get("If-Range");
      const range =
        ifRange == null || ifRange === etag
          ? req.range(length, { combine: true })
          : undefined;
      if (range === -1) {
        res.setHeader("Content-Range", `bytes */${length}`);
        res.status(416).end();
        return;
      }

      let body = blob.data;
      // Several parts (no browser asks) or a malformed header: the whole file
      if (
        Array.isArray(range) &&
        range.type === "bytes" &&
        range.length === 1
      ) {
        const { start, end } = range[0]!;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${length}`);
        res.status(206);
        body = blob.data.subarray(start, end + 1);
      }
      res.setHeader("Content-Length", body.length);

      sent = await sendBody(res, body);
      if (sent > 0) {
        config.bytesServed?.record(userId, ownerId ?? userId, appId, sent);
      }
    } finally {
      // What was reserved and not sent: a 304, a part, a client that went away
      if (size > sent) {
        config.watchdog.dec(
          rateLimitNames.downloadBytes,
          userId,
          appId,
          size - sent,
        );
      }
    }
  },
);
