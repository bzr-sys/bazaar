import { createHash, randomInt } from "node:crypto";
import Joi from "joi";
import { uuidv7 } from "uuidv7";
import type { Request, Response, ServerConfig } from "../types/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { BlobStore } from "../blob/types.ts";
import type {
  App,
  AppSite,
  SiteDeploy,
  Organization,
  SlugRecord,
  UserRecord,
} from "../types/db-records.ts";
import type { FullStore } from "../bazaar/store.ts";
import type { DbError } from "../types/db-error.ts";
import { keyGenFailed } from "../types/db-error.ts";
import { err, ok, type Result } from "../types/result.ts";
import { checkBlobStorageQuota } from "../db/lifecycle/quota.ts";
import {
  createRestHandler,
  sendResult,
  sendResultOr404,
} from "./handler-factory.ts";
import { limits } from "../limits/hooks.ts";
import { managedApp } from "./listings.ts";
import {
  SLUG_SUFFIX_LENGTH,
  slugBase,
  speaksForUs,
} from "../utils/slug-base.ts";

/** As an app file upload */
export const MAX_SITE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SITE_FILES = 2000;
export const MAX_IMMUTABLE_PREFIXES = 20;

/** No vowels (no words), no look-alikes (0/o, 1/l/i) */
const SLUG_SUFFIX_CHARS = "bcdfghjkmnpqrstvwxz23456789";

/** The random characters that end a generated slug */
export function randomSlugSuffix(): string {
  let suffix = "";
  for (let i = 0; i < SLUG_SUFFIX_LENGTH; i++) {
    suffix += SLUG_SUFFIX_CHARS[randomInt(SLUG_SUFFIX_CHARS.length)];
  }
  return suffix;
}

/**
 * Claim `{slugBase(name)}-{suffix}` for the app, with a new suffix while one
 * is taken
 */
export async function claimNewSlug(
  slugs: Pick<FullStore<SlugRecord>, "insert">,
  appId: string,
  name: string,
  suffix: () => string = randomSlugSuffix,
): Promise<Result<string, DbError>> {
  for (let tries = 0; tries < 10; tries++) {
    const slug = `${slugBase(name)}-${suffix()}`;
    // Next to a role, the suffix can complete our name: `help-b` + `-zr…`
    if (speaksForUs(slug)) continue;
    const claimed = await slugs.insert({ id: slug, appId });
    if (claimed.success) return ok(slug);
    if (claimed.error.type !== "DUPLICATE_ID") return err(claimed.error);
  }
  return err(keyGenFailed());
}

/**
 * Give every app without a slug one. Runs at every start, so apps from before
 * slugs get theirs once
 */
export async function fillSlugs(stores: {
  apps: Pick<FullStore<App>, "getAll" | "update">;
  slugs: Pick<FullStore<SlugRecord>, "insert">;
}): Promise<Result<void, DbError>> {
  const apps = await stores.apps.getAll();
  if (!apps.success) return apps;
  for (const app of apps.value) {
    if (app.site != null || app.deletedAt != null) continue;
    const slug = await claimNewSlug(stores.slugs, app.id, app.name);
    if (!slug.success) return slug;
    const updated = await stores.apps.update({
      ...app,
      site: { slug: slug.value, spa: true },
    });
    if (!updated.success) return updated;
  }
  return ok(undefined);
}

/** The app as its managers see it: with its site's address, when sites are served */
export function withSiteUrl<T extends Pick<App, "site">>(
  config: ServerConfig,
  req: Request,
  app: T,
): T & { siteUrl?: string } {
  const slug = app.site?.slug;
  const url = slug == null ? undefined : siteUrl(config, req, slug);
  return url == null ? app : { ...app, siteUrl: url };
}

/** A file of a deploy */
export interface SiteFile {
  path: string;
  size: number;
  sha256: string;
}

export interface SiteManifest {
  files: SiteFile[];
  /**
   * Path prefixes (`assets/`) of files that never change, named by their
   * content's hash: cached for a year, and no SPA fallback under them
   */
  immutable?: string[];
}

/** A deploy's preview label: the last 8 characters of its ID (random in a UUIDv7) */
export const previewLabel = (deployId: string) => deployId.slice(-8);

/** A preview's host label: `{preview label}--{slug}`. Slugs have no `--` */
export const previewHostLabel = /^([0-9a-f]{8})--(.+)$/;

/** Where sites are stored */
export const siteStore = (config: ServerConfig): BlobStore =>
  config.publicBlobStore ?? config.blobStore;

export const manifestKey = (appId: string, deployId: string) =>
  `sites/${appId}/${deployId}.json`;
export const siteFileKey = (appId: string, deployId: string, path: string) =>
  `sites/${appId}/${deployId}/${path}`;

/** A path in a site: relative, no empty, `.` or `..` segments, no control characters */
export function validSitePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return false;
  return path.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

export async function readManifest(
  store: BlobStore,
  appId: string,
  deployId: string,
): Promise<SiteManifest | null> {
  const blob = await store.get(manifestKey(appId, deployId));
  if (blob == null) return null;
  return JSON.parse(blob.data.toString("utf8")) as SiteManifest;
}

/** Delete a deploy's files and manifest */
async function deleteDeploy(
  store: BlobStore,
  appId: string,
  deployId: string,
): Promise<void> {
  await store.deletePrefix(`sites/${appId}/${deployId}/`);
  await store.delete(manifestKey(appId, deployId));
}

async function saveSite(
  stores: BazaarStores,
  app: App,
  site: AppSite | undefined,
): Promise<ReturnType<BazaarStores["apps"]["update"]>> {
  const updated = { ...app, site };
  if (site === undefined) delete updated.site;
  return stores.apps.update(updated);
}

/**
 * The app's site with `change` applied, a new slug claimed in `slugs`; the
 * app's site as it is without a change. null: answered (409 taken). After
 * saving the app, `settleSlug`.
 */
export async function changedSite(
  stores: BazaarStores,
  app: App,
  change: { slug?: string; spa?: boolean },
  res: Response,
): Promise<AppSite | undefined | null> {
  if (change.slug === undefined && change.spa === undefined) return app.site;
  const old = app.site?.slug;
  const slug = change.slug ?? old;
  if (slug == null) {
    res.status(400).send({ message: "Choose a slug first" });
    return null;
  }
  if (old !== slug) {
    const claimed = await stores.slugs.insert({ id: slug, appId: app.id });
    if (!claimed.success) {
      if (claimed.error.type === "DUPLICATE_ID") {
        res.status(409).send({ message: "This slug is taken" });
        return null;
      }
      res.status(500).send({ message: claimed.error.message });
      return null;
    }
  }
  return {
    spa: true,
    ...app.site,
    slug,
    ...(change.spa === undefined ? {} : { spa: change.spa }),
  };
}

/** After saving the app: free the slug it left, or, when saving failed, the one it claimed */
export async function settleSlug(
  stores: BazaarStores,
  old: string | undefined,
  slug: string | undefined,
  saved: boolean,
): Promise<void> {
  if (old === slug) return;
  const freed = saved ? old : slug;
  if (freed != null) await stores.slugs.delete(freed);
}

/** Delete every deploy's files of the app's site */
export async function deleteSiteFiles(
  config: ServerConfig,
  app: App,
): Promise<void> {
  for (const deploy of app.site?.deploys ?? []) {
    await deleteDeploy(siteStore(config), app.id, deploy.id);
  }
}

/**
 * Unpublish: delete every deploy, so nothing is served. The slug stays the app's
 * Request param is appId
 */
export const deleteDeploys = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const app = await managedApp(stores, req.params.appId!, userId, res);
    if (app === null) return;
    const site = app.site;
    if (site == null) {
      res.status(404).send({ message: "The app has no site" });
      return;
    }
    const kept: AppSite = { ...site };
    delete kept.deployId;
    delete kept.deploys;
    if (sendResult(res, await saveSite(stores, app, kept)) === null) return;
    await deleteSiteFiles(config, app);
    res.send(withSiteUrl(config, req, { ...app, site: kept }));
  },
);

const deploySchema = Joi.object<SiteManifest>({
  files: Joi.array()
    .items(
      Joi.object({
        path: Joi.string().required(),
        size: Joi.number()
          .integer()
          .min(0)
          .max(MAX_SITE_FILE_BYTES)
          .required()
          .messages({
            "number.max": `A file can be at most ${MAX_SITE_FILE_BYTES / 1024 / 1024} MB`,
          }),
        sha256: Joi.string()
          .pattern(/^[0-9a-f]{64}$/)
          .required(),
      }),
    )
    .min(1)
    .max(MAX_SITE_FILES)
    .required()
    .messages({
      "array.max": `A deploy can have at most ${MAX_SITE_FILES} files`,
    }),
  immutable: Joi.array()
    .items(
      Joi.string()
        .custom((value: string, helpers) =>
          value.endsWith("/") && validSitePath(value.slice(0, -1))
            ? value
            : helpers.error("prefix.invalid"),
        )
        .messages({
          "prefix.invalid":
            "An immutable prefix must be a folder of the site ending in / (like assets/)",
        }),
    )
    .max(MAX_IMMUTABLE_PREFIXES),
});

/**
 * Start a deploy: the files it will have. Upload each, then activate it, or
 * look at it first at its `previewUrl`
 * Request param is appId
 * Request body is {files: [{path, size, sha256}], immutable?: string[]}
 */
export const createDeploy = createRestHandler(
  { schema: deploySchema },
  async ({ value, userId, stores, config, req, res }) => {
    const app = await managedApp(stores, req.params.appId!, userId, res);
    if (app === null) return;
    if (app.site == null) {
      res.status(400).send({ message: "Choose a slug first" });
      return;
    }
    const paths = new Set<string>();
    for (const file of value.files) {
      if (!validSitePath(file.path)) {
        res.status(400).send({ message: `Invalid path: ${file.path}` });
        return;
      }
      if (paths.has(file.path)) {
        res.status(400).send({ message: `Path listed twice: ${file.path}` });
        return;
      }
      paths.add(file.path);
    }
    const ownerResult: Result<UserRecord | Organization | null, DbError> =
      app.ownerType === "org"
        ? await stores.orgs.getById(app.ownerId)
        : await stores.users.account(app.ownerId);
    const owner = sendResultOr404(res, ownerResult, "Owner does not exist");
    if (owner === null) return;
    const bytes = value.files.reduce((sum, f) => sum + f.size, 0);
    // The owner's own file storage (an org's: its primary team, of its ID)
    const room = await checkBlobStorageQuota(stores, userId, app.ownerId, {
      bytes,
      appData: config.appData,
    });
    if (!room.success) {
      res.status(413).json(room.error);
      return;
    }

    const store = siteStore(config);
    const deploy: SiteDeploy = {
      id: uuidv7(),
      createdAt: new Date().toISOString(),
      files: value.files.length,
      bytes,
    };
    const manifest: SiteManifest = {
      files: value.files,
      ...((value.immutable ?? []).length > 0
        ? { immutable: value.immutable }
        : {}),
    };
    await store.put(
      manifestKey(app.id, deploy.id),
      Buffer.from(JSON.stringify(manifest)),
      "application/json",
    );

    // Keep the served deploy and the newest others, as many as the owner may
    const others = (app.site.deploys ?? []).filter(
      (d) => d.id !== app.site?.deployId,
    );
    const kept = Math.max(2, limits().siteDeploys(owner)) - 1;
    const dropped = others.slice(0, Math.max(0, others.length + 1 - kept));
    const site: AppSite = {
      ...app.site,
      deploys: [
        ...(app.site.deploys ?? []).filter((d) => !dropped.includes(d)),
        deploy,
      ],
    };
    if (sendResult(res, await saveSite(stores, app, site)) === null) {
      await store.delete(manifestKey(app.id, deploy.id));
      return;
    }
    for (const d of dropped) await deleteDeploy(store, app.id, d.id);
    const previewUrl = siteUrl(
      config,
      req,
      `${previewLabel(deploy.id)}--${app.site.slug}`,
    );
    res
      .status(201)
      .send({ ...deploy, ...(previewUrl != null ? { previewUrl } : {}) });
  },
);

/** The app's deploy of this ID, or sends 404 */
function deployOf(
  app: App,
  deployId: string,
  res: Response,
): SiteDeploy | null {
  const deploy = app.site?.deploys?.find((d) => d.id === deployId);
  if (deploy == null) {
    res.status(404).send({ message: "Deploy not found" });
    return null;
  }
  return deploy;
}

/**
 * Upload one file of a deploy, as the raw body
 * Request params are appId, deployId and the file's path
 */
export const putDeployFile = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const app = await managedApp(stores, req.params.appId!, userId, res);
    if (app === null) return;
    const deploy = deployOf(app, req.params.deployId!, res);
    if (deploy === null) return;
    const segments = (req.params as unknown as { path?: string[] }).path ?? [];
    const path = segments.join("/");
    const store = siteStore(config);
    const manifest = await readManifest(store, app.id, deploy.id);
    const file = manifest?.files.find((f) => f.path === path);
    if (file == null) {
      res.status(404).send({ message: "The deploy has no such file" });
      return;
    }
    const body: unknown = req.body;
    const data = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
    const sha256 = createHash("sha256").update(data).digest("hex");
    if (data.length !== file.size || sha256 !== file.sha256) {
      res.status(400).send({
        message: "The file's size or SHA-256 isn't what the deploy lists",
      });
      return;
    }
    await store.put(
      siteFileKey(app.id, deploy.id, path),
      data,
      siteContentType(path),
    );
    res.status(204).end();
  },
);

/**
 * Serve this deploy: once all its files are uploaded, or to roll back
 * Request params are appId and deployId
 */
export const activateDeploy = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const app = await managedApp(stores, req.params.appId!, userId, res);
    if (app === null) return;
    const deploy = deployOf(app, req.params.deployId!, res);
    if (deploy === null) return;
    const store = siteStore(config);
    const manifest = await readManifest(store, app.id, deploy.id);
    const missing: string[] = [];
    for (const file of manifest?.files ?? []) {
      if (!(await store.exists(siteFileKey(app.id, deploy.id, file.path)))) {
        missing.push(file.path);
      }
    }
    if (manifest == null || missing.length > 0) {
      res.status(400).send({
        message: `Files not uploaded yet: ${missing.slice(0, 20).join(", ")}`,
        missing,
      });
      return;
    }
    const activated: SiteDeploy = {
      ...deploy,
      activatedAt: new Date().toISOString(),
    };
    const site: AppSite = {
      ...app.site!,
      deployId: deploy.id,
      deploys: app.site!.deploys!.map((d) =>
        d.id === deploy.id ? activated : d,
      ),
    };
    if (sendResult(res, await saveSite(stores, app, site)) === null) return;
    res.send({ ...activated, url: siteUrl(config, req, site.slug) });
  },
);

/** The sites domain with this request's port: `{slug}.` before it is a site's host */
function sitesHost(config: ServerConfig, req: Request): string | undefined {
  if (config.sitesDomain == null) return undefined;
  const port = /:\d+$/.exec(req.get("host") ?? "")?.[0] ?? "";
  return `${config.sitesDomain}${port}`;
}

/** Where the site is served, on this request's scheme and port */
export function siteUrl(
  config: ServerConfig,
  req: Request,
  slug: string,
): string | undefined {
  const host = sitesHost(config, req);
  return host == null ? undefined : `${req.protocol}://${slug}.${host}`;
}

/**
 * `uri` at one of the app's previews (`{preview}--{slug}.{domain}`) moved to
 * its site address (`{slug}.{domain}`): logins may come back to a preview
 * where they may to the site. Else null
 */
export function previewToSite(
  config: ServerConfig,
  req: Request,
  uri: string,
  slug: string | undefined,
): string | null {
  const sites = sitesHost(config, req);
  if (sites == null || slug == null) return null;
  const host = hostOf(uri);
  if (host == null) return null;
  const preview = previewHostLabel.exec(
    host.endsWith(`.${sites}`) ? host.slice(0, -sites.length - 1) : "",
  );
  if (preview?.[2] !== slug) return null;
  return uri.replace(`//${host}`, `//${slug}.${sites}`);
}

/** `url`'s host with its port when not the scheme's default, as `URL.host`; undefined when it doesn't parse */
function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/**
 * A URL on another site than `slug`'s, which only the app owning it may use:
 * apps would get each other's logins, or an old address once it's freed. Only
 * where sites are served counts: the sites domain on this server's port (a
 * dev server on `name.localhost:5199` is no site of the mock's on :3390). Its
 * label for the refusal, else undefined
 */
export function foreignSiteUrl(
  config: ServerConfig,
  req: Request,
  urls: { label: string; url: string }[],
  slug: string | undefined,
): string | undefined {
  const sites = sitesHost(config, req);
  if (sites == null) return undefined;
  return urls.find(({ url }) => {
    const host = hostOf(url);
    return (
      host != null &&
      host.endsWith(`.${sites}`) &&
      (slug == null || host !== `${slug}.${sites}`)
    );
  })?.label;
}

export function foreignSiteMessage(
  config: ServerConfig,
  req: Request,
  label: string,
): string {
  return `${label} may be on ${sitesHost(config, req)} only as the app's own site address, which follows its slug`;
}

/** `url` on the old slug's site moved to the new slug's, else as it was */
export function movedToSlug(
  config: ServerConfig,
  req: Request,
  url: string,
  old: string | undefined,
  slug: string | undefined,
): string {
  const sites = sitesHost(config, req);
  if (sites == null || old == null || slug == null || old === slug) return url;
  if (hostOf(url) !== `${old}.${sites}`) return url;
  return url.replace(`//${old}.${sites}`, `//${slug}.${sites}`);
}

/**
 * Where new apps' sites go, for the dashboard's preview: `{domain}` (with this
 * request's port) or null when this server has no sites
 */
export const getSitesDomain = createRestHandler(
  {},
  async ({ config, req, res }) => {
    res.send({ domain: sitesHost(config, req) ?? null });
  },
);

/** Content types by extension; others are `application/octet-stream` */
const contentTypes: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

export function siteContentType(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  return contentTypes[ext] ?? "application/octet-stream";
}
