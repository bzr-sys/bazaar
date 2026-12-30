/**
 * Publishing a site in one request: a tool gets a link that works for a few
 * minutes and once, and whoever runs the tool's commands sends the site's
 * folder there as a .tar.gz. For MCP clients, whose tool calls would have a
 * model write out every file.
 */
import { createHash } from "node:crypto";
import { createGunzip } from "node:zlib";
import { uuidv7 } from "uuidv7";
import type {
  NextFunction,
  Request,
  Response,
  ServerConfig,
} from "../types/index.ts";
import type { AppSite, SiteDeploy } from "../types/db-records.ts";
import type { BlobStore } from "../blob/types.ts";
import { toolTokenRefusal } from "../tools/grant-check.ts";
import { TarError, tarEntries } from "../utils/tar.ts";
import {
  UPLOAD_LINK_SECONDS,
  signUploadToken,
  verifyUploadToken,
} from "../utils/upload-link.ts";
import { createRestHandler, sendResult } from "./handler-factory.ts";
import { managedApp } from "./listings.ts";
import {
  MAX_SITE_FILES,
  MAX_SITE_FILE_BYTES,
  deleteDeploy,
  manifestKey,
  ownerOf,
  saveSite,
  siteContentType,
  siteFileKey,
  siteFits,
  siteStore,
  siteUrl,
  validSitePath,
  withDeploy,
  type SiteFile,
  type SiteManifest,
} from "./sites.ts";

const MB = 1024 * 1024;
/** Of the archive unpacked, its headers too */
export const MAX_ARCHIVE_BYTES = 200 * MB;

const usedMessage =
  "This upload link was used, or a later one was: ask for a new one";

/**
 * A link to publish the app's site with, for tools: `{path, expiresAt}`, the
 * path on this server, as the tool knows best where it reaches it
 * Request param is appId
 */
export const createUploadLink = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    if (req.tokenId == null) {
      res.status(400).send({ message: "Upload links are for tools" });
      return;
    }
    const app = await managedApp(stores, req.params.appId!, userId, res);
    if (app === null) return;
    if (app.site == null) {
      res.status(400).send({ message: "Choose a slug first" });
      return;
    }
    const token = signUploadToken(
      { user: userId, app: app.id, grant: req.tokenId },
      config.fileUrlSecret,
    );
    res.status(201).send({
      path: `/api/v1/apps/${encodeURIComponent(app.id)}/deploys/upload?token=${token}`,
      expiresAt: new Date(
        Date.now() + UPLOAD_LINK_SECONDS * 1000,
      ).toISOString(),
    });
  },
);

/** The link's token, while the tool login it was made for may still change the app */
export const authenticateUpload =
  (config: ServerConfig) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { token } = req.query;
    const claims =
      typeof token === "string"
        ? verifyUploadToken(token, config.fileUrlSecret)
        : null;
    if (claims == null || claims.app !== req.params.appId) {
      res.status(401).json({
        message: "Invalid or expired upload link: ask for a new one",
      });
      return;
    }
    const refusal = await toolTokenRefusal(
      config.stores,
      claims.grant,
      claims.user,
      claims.app,
      ["apps:write"],
    );
    if (!refusal.success) {
      res.status(500).json({ message: "Internal error" });
      return;
    }
    if (refusal.value != null) {
      res.status(401).json({ message: refusal.value });
      return;
    }
    req.user = claims.user;
    req.tokenId = claims.grant;
    res.locals.uploadLink = claims.link;
    next();
  };

/** What's wrong with the archive, for its sender */
class ArchiveError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** The request's body unzipped. The request stays open, for an answer to its errors */
async function* unzipped(req: Request): AsyncGenerator<Buffer> {
  const gunzip = createGunzip();
  const aborted = () => gunzip.destroy(new Error("The upload was cut off"));
  req.once("aborted", aborted);
  req.once("error", aborted);
  req.pipe(gunzip);
  let bytes = 0;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > MAX_ARCHIVE_BYTES) {
        throw new ArchiveError(
          `A site uploaded at once can be at most ${MAX_ARCHIVE_BYTES / MB} MB unpacked. Publish it with bzr apps deploy`,
          413,
        );
      }
      yield chunk;
    }
  } finally {
    req.off("aborted", aborted);
    req.off("error", aborted);
    req.unpipe(gunzip);
    gunzip.destroy();
  }
}

/** Store the archive's files as the deploy's, as they come in. Hidden files stay out, as in `bzr apps deploy` */
async function storeArchive(
  req: Request,
  store: BlobStore,
  appId: string,
  deployId: string,
): Promise<SiteFile[]> {
  const files = new Map<string, SiteFile>();
  for await (const entry of tarEntries(unzipped(req))) {
    if (entry.type === "directory") continue;
    const path = entry.name.replace(/^(\.\/+)+/, "");
    if (!validSitePath(path)) {
      throw new ArchiveError(`Invalid path: ${entry.name.slice(0, 200)}`);
    }
    if (path.split("/").some((s) => s.startsWith(".") && s !== ".well-known")) {
      continue;
    }
    if (entry.type !== "file") {
      throw new ArchiveError(
        `Only plain files can be published, not links: ${path}`,
      );
    }
    if (files.has(path)) throw new ArchiveError(`Path listed twice: ${path}`);
    if (files.size === MAX_SITE_FILES) {
      throw new ArchiveError(
        `A deploy can have at most ${MAX_SITE_FILES} files`,
      );
    }
    if (entry.size > MAX_SITE_FILE_BYTES) {
      throw new ArchiveError(
        `A file can be at most ${MAX_SITE_FILE_BYTES / MB} MB: ${path}`,
      );
    }
    const data = await entry.read();
    await store.put(
      siteFileKey(appId, deployId, path),
      data,
      siteContentType(path),
    );
    files.set(path, {
      path,
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    });
  }
  if (!files.has("index.html")) {
    throw new ArchiveError(
      "No index.html at the top of the archive: pack the built folder's contents, as tar -C <folder> . does",
    );
  }
  return [...files.values()];
}

/** The archive's fault, or its sender's */
function archiveError(e: unknown): ArchiveError | undefined {
  if (e instanceof ArchiveError) return e;
  if (e instanceof TarError) return new ArchiveError(e.message);
  const code = (e as NodeJS.ErrnoException | null)?.code ?? "";
  // zlib's: Z_DATA_ERROR, Z_BUF_ERROR
  return code.startsWith("Z_")
    ? new ArchiveError("Not a .tar.gz, or a damaged one")
    : undefined;
}

/**
 * Publish the site in the body, a .tar.gz of its folder: a deploy that's served
 * right away. Answers the deploy with `url`
 * Request param is appId; the link's token is in the query
 */
export const uploadSite = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const link = res.locals.uploadLink as string;
    /** The app, when the link still works for it; else answers */
    const current = async () => {
      const app = await managedApp(stores, req.params.appId!, userId, res);
      if (app === null) return null;
      if (app.site == null) {
        res.status(400).send({ message: "Choose a slug first" });
        return null;
      }
      if (app.site.uploadLink != null && link <= app.site.uploadLink) {
        res.status(401).send({ message: usedMessage });
        return null;
      }
      return { app, site: app.site };
    };
    const before = await current();
    if (before === null) return;
    // Full already: refused before storing anything
    if (!(await siteFits(config, before.app, userId, 1, res))) return;

    const store = siteStore(config);
    const appId = before.app.id;
    const deployId = uuidv7();
    let published = false;
    try {
      const files = await storeArchive(req, store, appId, deployId);
      const bytes = files.reduce((sum, f) => sum + f.size, 0);
      // Again: the upload took a while
      const now = await current();
      if (now === null) return;
      const owner = await ownerOf(stores, now.app, res);
      if (owner === null) return;
      if (!(await siteFits(config, now.app, userId, bytes, res))) return;
      const manifest: SiteManifest = { files };
      await store.put(
        manifestKey(appId, deployId),
        Buffer.from(JSON.stringify(manifest)),
        "application/json",
      );
      const at = new Date().toISOString();
      const deploy: SiteDeploy = {
        id: deployId,
        createdAt: at,
        files: files.length,
        bytes,
        activatedAt: at,
      };
      const added = withDeploy(now.site, deploy, owner);
      const site: AppSite = { ...added.site, deployId, uploadLink: link };
      if (sendResult(res, await saveSite(stores, now.app, site)) === null) {
        return;
      }
      published = true;
      for (const d of added.dropped) await deleteDeploy(store, appId, d.id);
      res.status(201).send({ ...deploy, url: siteUrl(config, req, site.slug) });
    } catch (e) {
      const error = archiveError(e);
      if (error == null) throw e;
      res.status(error.status).send({ message: error.message });
    } finally {
      if (!published) await deleteDeploy(store, appId, deployId);
    }
  },
);
