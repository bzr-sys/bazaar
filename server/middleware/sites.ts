import type express from "express";
import type { ServerConfig } from "../types/index.ts";
import type { App } from "../types/db-records.ts";
import {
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

/** The file a request path gets: itself, its `index.html`, or the SPA's */
function fileFor(
  manifest: SiteManifest,
  urlPath: string,
  spa: boolean,
): { file: SiteFile; status: number } | null {
  const byPath = new Map(manifest.files.map((f) => [f.path, f]));
  let path: string;
  try {
    path = decodeURIComponent(urlPath).replace(/^\/+/, "");
  } catch {
    return null;
  }
  const candidates =
    path === "" || path.endsWith("/")
      ? [`${path}index.html`]
      : [path, `${path}/index.html`];
  for (const candidate of candidates) {
    const file = byPath.get(candidate);
    if (file) return { file, status: 200 };
  }
  const fallback = spa ? byPath.get("index.html") : undefined;
  if (fallback) return { file: fallback, status: 200 };
  const notFound = byPath.get("404.html");
  if (notFound) return { file: notFound, status: 404 };
  return null;
}

/** The site name a host names, under `sitesDomain` */
export function siteNameOf(host: string, sitesDomain: string): string | null {
  const suffix = `.${sitesDomain}`;
  if (!host.endsWith(suffix)) return null;
  const name = host.slice(0, -suffix.length);
  return name.includes(".") || name === "" ? null : name;
}

const notFound = (res: express.Response) =>
  res.status(404).type("text/plain").send("Site not found");

/**
 * Serve the file at `path` of the site `name`. `atOwner`: through the
 * deployment's `atOwner`, as a request from outside; a deployment that
 * already handed the request to the owner's server passes false
 */
export async function serveSite(
  config: ServerConfig,
  name: string,
  path: string,
  req: express.Request,
  res: express.Response,
  atOwner = true,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).set("Allow", "GET, HEAD").end();
    return;
  }
  const claim = await config.stores.sites.getById(name);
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
  if (
    app == null ||
    app.deletedAt != null ||
    site?.name !== name ||
    site.disabled === true ||
    site.deployId == null
  ) {
    notFound(res);
    return;
  }

  const serve = async () => {
    const manifest = await manifestOf(config, app.id, site.deployId!);
    const found = manifest && fileFor(manifest, path, site.spa === true);
    if (!found) {
      notFound(res);
      return;
    }
    const { file, status } = found;
    const etag = `"${file.sha256}"`;
    res.set({
      ETag: etag,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": siteContentType(file.path),
    });
    if (status === 200 && req.get("If-None-Match") === etag) {
      res.status(304).end();
      return;
    }
    const blob = await siteStore(config).get(
      siteFileKey(app.id, site.deployId!, file.path),
    );
    if (blob == null) {
      notFound(res);
      return;
    }
    res.status(status).send(blob.data);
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
 * Serve apps' static sites at `{name}.{sitesDomain}`. Requests to other hosts
 * go on to the API and dashboard
 */
export function serveSites(config: ServerConfig): express.RequestHandler {
  const sitesDomain = config.sitesDomain!;
  return async (req, res, next) => {
    const name = siteNameOf(req.hostname, sitesDomain);
    if (name == null) {
      next();
      return;
    }
    await serveSite(config, name, req.path, req, res);
  };
}
