import { pipeline } from "node:stream/promises";
import type express from "express";
import type { ServerConfig } from "../types/index.ts";
import type { App } from "../types/db-records.ts";
import {
  previewHostLabel,
  previewLabel,
  readManifest,
  siteContentType,
  siteFileKey,
  siteStore,
  type SiteFile,
  type SiteManifest,
} from "../controllers/sites.ts";

/** Manifests by deploy ID. A deploy's files never change, so neither does its manifest */
const manifests = new Map<string, SiteManifest>();
const MAX_CACHED_MANIFESTS = 500;

async function manifestOf(
  config: ServerConfig,
  appId: string,
  deployId: string,
): Promise<SiteManifest | null> {
  const cached = manifests.get(deployId);
  if (cached) return cached;
  const manifest = await readManifest(siteStore(config), appId, deployId);
  if (manifest == null) return null;
  if (manifests.size >= MAX_CACHED_MANIFESTS) {
    manifests.delete(manifests.keys().next().value!);
  }
  manifests.set(deployId, manifest);
  return manifest;
}

/** A request path as a site path: decoded, no leading slash; null when it doesn't decode */
function sitePathOf(urlPath: string): string | null {
  try {
    return decodeURIComponent(urlPath).replace(/^\/+/, "");
  } catch {
    return null;
  }
}

/** Under one of the deploy's immutable prefixes: hashed files that never change */
const isImmutable = (manifest: SiteManifest, path: string) =>
  (manifest.immutable ?? []).some((prefix) => path.startsWith(prefix));

interface Found {
  /** The deploy whose file it is */
  deployId: string;
  file: SiteFile;
  status: number;
  immutable: boolean;
}

/**
 * The file a request path gets: itself, its `index.html`, or the SPA's. Under
 * an immutable prefix only itself, else from a kept older deploy: a tab opened
 * before a deploy still loads its code
 */
async function fileFor(
  config: ServerConfig,
  app: App,
  deployId: string,
  manifest: SiteManifest,
  path: string,
  spa: boolean,
): Promise<Found | null> {
  const byPath = new Map(manifest.files.map((f) => [f.path, f]));
  const notFound = (): Found | null => {
    const file = byPath.get("404.html");
    return file ? { deployId, file, status: 404, immutable: false } : null;
  };
  if (isImmutable(manifest, path)) {
    const file = byPath.get(path);
    if (file) return { deployId, file, status: 200, immutable: true };
    for (const older of [...(app.site?.deploys ?? [])].reverse()) {
      if (older.id === deployId) continue;
      const theirs = await manifestOf(config, app.id, older.id);
      if (theirs == null || !isImmutable(theirs, path)) continue;
      const kept = theirs.files.find((f) => f.path === path);
      if (kept) {
        return { deployId: older.id, file: kept, status: 200, immutable: true };
      }
    }
    return notFound();
  }
  const candidates =
    path === "" || path.endsWith("/")
      ? [`${path}index.html`]
      : [path, `${path}/index.html`];
  for (const candidate of candidates) {
    const file = byPath.get(candidate);
    if (file) return { deployId, file, status: 200, immutable: false };
  }
  const fallback = spa ? byPath.get("index.html") : undefined;
  if (fallback) {
    return { deployId, file: fallback, status: 200, immutable: false };
  }
  return notFound();
}

/**
 * The site a host names under `sitesDomain`: `{slug}`, or a kept deploy's
 * preview at `{preview label}--{slug}` (slugs have no `--`)
 */
export function siteHostOf(
  host: string,
  sitesDomain: string,
): { slug: string; preview?: string } | null {
  const label = siteSlugOf(host, sitesDomain);
  if (label == null) return null;
  const preview = previewHostLabel.exec(label);
  return preview
    ? { slug: preview[2]!, preview: preview[1]! }
    : { slug: label };
}

/**
 * The site label a host names, under `sitesDomain`: its slug, or
 * `{preview}--{slug}` (`siteHostOf` splits it)
 */
export function siteSlugOf(host: string, sitesDomain: string): string | null {
  const suffix = `.${sitesDomain}`;
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  return slug.includes(".") || slug === "" ? null : slug;
}

const notFound = (res: express.Response) =>
  res.status(404).type("text/plain").send("Site not found");

/**
 * Serve the file at `path` of the site `slug`. `atOwner`: through the
 * deployment's `atOwner`, as a request from outside; a deployment that
 * already handed the request to the owner's server passes false. `preview`:
 * serve the kept deploy of this preview label instead of the active one
 */
export async function serveSite(
  config: ServerConfig,
  slug: string,
  urlPath: string,
  req: express.Request,
  res: express.Response,
  atOwner = true,
  preview?: string,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).set("Allow", "GET, HEAD").end();
    return;
  }
  const claim = await config.stores.slugs.getById(slug);
  if (!claim.success) {
    res.status(500).end();
    return;
  }
  if (claim.value == null) {
    notFound(res);
    return;
  }
  const appResult = await config.stores.apps.getById(claim.value.appId);
  if (!appResult.success) {
    res.status(500).end();
    return;
  }
  const app: App | null = appResult.value;
  const site = app?.site;
  if (app == null || app.deletedAt != null || site?.slug !== slug) {
    notFound(res);
    return;
  }
  const deployId =
    preview == null
      ? site.deployId
      : site.deploys?.find((d) => previewLabel(d.id) === preview)?.id;
  if (deployId == null) {
    notFound(res);
    return;
  }

  const serve = async () => {
    const manifest = await manifestOf(config, app.id, deployId);
    const path = sitePathOf(urlPath);
    const found =
      manifest == null || path == null
        ? null
        : await fileFor(
            config,
            app,
            deployId,
            manifest,
            path,
            site.spa === true,
          );
    if (found == null) {
      notFound(res);
      return;
    }
    const { file, status } = found;
    const etag = `"${file.sha256}"`;
    res.set({
      ETag: etag,
      "Cache-Control":
        found.immutable && status === 200
          ? "public, max-age=31536000, immutable"
          : // A CDN in front answers repeat requests; a new deploy shows
            // within a minute
            "public, max-age=60",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": siteContentType(file.path),
    });
    // A preview is for the app's makers, not search engines
    if (preview != null) res.set("X-Robots-Tag", "noindex");
    if (status === 200 && req.get("If-None-Match") === etag) {
      res.status(304).end();
      return;
    }
    if (req.method === "HEAD") {
      res.status(status).set("Content-Length", String(file.size)).end();
      return;
    }
    const blob = await siteStore(config).getStream(
      siteFileKey(app.id, found.deployId, file.path),
    );
    if (blob == null) {
      notFound(res);
      return;
    }
    res.status(status).set("Content-Length", String(blob.size));
    // A store that fails halfway: the response ends short, the client retries
    await pipeline(blob.body, res).catch(() => undefined);
  };

  // Where the app's owner keeps their data, the site's files are
  const hook = atOwner ? config.extensions?.atOwner : undefined;
  if (hook) {
    await hook(app.ownerId, req, res, () => void serve());
    return;
  }
  await serve();
}

/**
 * Serve apps' static sites at `{slug}.{sitesDomain}`. Requests to other hosts
 * go on to the API and dashboard
 */
export function serveSites(config: ServerConfig): express.RequestHandler {
  const sitesDomain = config.sitesDomain!;
  return async (req, res, next) => {
    const site = siteHostOf(req.hostname, sitesDomain);
    if (site == null) {
      next();
      return;
    }
    await serveSite(config, site.slug, req.path, req, res, true, site.preview);
  };
}
