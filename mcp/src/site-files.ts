import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export type SiteFile = {
  /** In the site, with `/` */
  path: string;
  /** On this computer */
  file: string;
  size: number;
  sha256: string;
};

/** Every file under `dir` but hidden ones (`.git`, `.env`), except `.well-known` */
export async function siteFiles(dir: string): Promise<SiteFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const path = relative(dir, file).split(sep).join("/");
    const hidden = path
      .split("/")
      .some((s) => s.startsWith(".") && s !== ".well-known");
    if (hidden) continue;
    const data = await readFile(file);
    const sha256 = createHash("sha256").update(data).digest("hex");
    files.push({ path, file, size: data.length, sha256 });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** A site's files as the server takes them: list, send each, activate */
export async function deploySite<T>(
  files: SiteFile[],
  appId: string,
  api: (method: string, path: string, body?: unknown) => Promise<unknown>,
): Promise<T & { id: string }> {
  const deploys = `/apps/${encodeURIComponent(appId)}/deploys`;
  const { id } = (await api("POST", deploys, {
    files: files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
  })) as { id: string };
  // A few uploads at once
  const queue = [...files];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let f = queue.shift(); f != null; f = queue.shift()) {
        const route = f.path.split("/").map(encodeURIComponent).join("/");
        await api(
          "PUT",
          `${deploys}/${id}/files/${route}`,
          await readFile(f.file),
        );
      }
    }),
  );
  return (await api("POST", `${deploys}/${id}/activate`)) as T & { id: string };
}
