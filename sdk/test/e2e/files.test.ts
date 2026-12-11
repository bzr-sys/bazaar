import { describe, it, expect, beforeAll } from "vitest";
import {
  BazaarError,
  ErrorTypes,
  GranteeType,
  isNoPermissionError,
  PermissionType,
} from "../../src/index";
import type {
  BazaarFile,
  BazaarMessage,
  FileListResult,
  FileMetadata,
  TransferProgress,
} from "../../src/index";
import { createTestClient, type TestClient } from "./setup/test-client";
import { BAZAAR_URI } from "./setup/constants";
import http from "node:http";

function waitFor<T>(timeout = 5000): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    setTimeout(() => rej(new Error("waitFor timed out")), timeout);
  });
  return { promise, resolve };
}

function filesApi(client: TestClient) {
  return client.bzr.files;
}

function getToken(): string {
  return localStorage.getItem("bazaar_token")!;
}

/**
 * Upload a file using Node's http module to avoid jsdom FormData issues.
 * Returns the BazaarFile metadata.
 */
function httpUpload(
  token: string,
  content: string | Buffer,
  filename: string,
  contentType: string,
  path?: string,
  ownerId?: string,
): Promise<BazaarFile> {
  return new Promise((resolve, reject) => {
    const boundary = "----BazaarTestBoundary" + Date.now();
    const data = typeof content === "string" ? Buffer.from(content) : content;

    let body = "";
    body += `--${boundary}\r\n`;
    body += `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`;
    body += `Content-Type: ${contentType}\r\n\r\n`;
    const bodyStart = Buffer.from(body);

    let bodyEnd = "\r\n";
    if (path != null) {
      bodyEnd += `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n${path}\r\n`;
    }
    if (ownerId != null) {
      bodyEnd += `--${boundary}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${ownerId}\r\n`;
    }
    bodyEnd += `--${boundary}--\r\n`;
    const bodyEndBuf = Buffer.from(bodyEnd);

    const fullBody = Buffer.concat([bodyStart, data, bodyEndBuf]);

    const url = new URL(`${BAZAAR_URI}/sdk-api/v1/files`);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": fullBody.length,
        },
      },
      (res) => {
        let responseData = "";
        res.on("data", (chunk) => (responseData += chunk));
        res.on("end", () => {
          if (res.statusCode! >= 400) {
            reject(
              new Error(`Upload failed (${res.statusCode}): ${responseData}`),
            );
            return;
          }
          const parsed = JSON.parse(responseData);
          resolve(parsed.data);
        });
      },
    );
    req.on("error", reject);
    req.write(fullBody);
    req.end();
  });
}

/**
 * Replace a file's binary content using Node's http module.
 */
function httpReplace(
  token: string,
  fileId: string,
  content: string | Buffer,
  filename: string,
  contentType: string,
): Promise<BazaarFile> {
  return new Promise((resolve, reject) => {
    const boundary = "----BazaarTestBoundary" + Date.now();
    const data = typeof content === "string" ? Buffer.from(content) : content;

    let body = "";
    body += `--${boundary}\r\n`;
    body += `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`;
    body += `Content-Type: ${contentType}\r\n\r\n`;
    const bodyStart = Buffer.from(body);
    const bodyEnd = Buffer.from(`\r\n--${boundary}--\r\n`);

    const fullBody = Buffer.concat([bodyStart, data, bodyEnd]);

    const url = new URL(
      `${BAZAAR_URI}/sdk-api/v1/files/${encodeURIComponent(fileId)}`,
    );
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": fullBody.length,
        },
      },
      (res) => {
        let responseData = "";
        res.on("data", (chunk) => (responseData += chunk));
        res.on("end", () => {
          if (res.statusCode! >= 400) {
            reject(
              new Error(`Replace failed (${res.statusCode}): ${responseData}`),
            );
            return;
          }
          resolve(JSON.parse(responseData).data);
        });
      },
    );
    req.on("error", reject);
    req.write(fullBody);
    req.end();
  });
}

/**
 * Download a file using Node's http module.
 */
function httpDownload(
  token: string,
  fileId: string,
  onProgress?: (event: { loaded: number; total: number | undefined }) => void,
): Promise<{ data: Buffer; contentType: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(
      `${BAZAAR_URI}/sdk-api/v1/files/${encodeURIComponent(fileId)}`,
    );
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      },
      (res) => {
        const contentLength = res.headers["content-length"];
        const total =
          contentLength != null ? parseInt(contentLength, 10) : undefined;
        const chunks: Buffer[] = [];
        let loaded = 0;
        res.on("data", (chunk) => {
          chunks.push(chunk);
          loaded += chunk.length;
          if (onProgress) onProgress({ loaded, total });
        });
        res.on("end", () => {
          if (res.statusCode! >= 400) {
            reject(
              new Error(
                `Download failed (${res.statusCode}): ${Buffer.concat(chunks).toString()}`,
              ),
            );
            return;
          }
          resolve({
            data: Buffer.concat(chunks),
            contentType: res.headers["content-type"] || "",
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Files API", () => {
  let client: TestClient;
  let token: string;

  beforeAll(async () => {
    client = await createTestClient();
    token = getToken();
  }, 15000);

  describe("upload", () => {
    it("should upload a file and return metadata", async () => {
      const result = await httpUpload(
        token,
        "hello world",
        "hello.txt",
        "text/plain",
      );

      expect(result.id).toBeDefined();
      expect(result.filename).toBe("hello.txt");
      expect(result.contentType).toBe("text/plain");
      expect(result.size).toBe(11);
      expect(result.path).toBe("");
      expect(result.createdAt).toBeDefined();
      expect(result.createdBy).toBe(client.userId);
    });

    it("should upload a file to a specific path", async () => {
      const result = await httpUpload(
        token,
        "image data",
        "avatar.png",
        "image/png",
        "images/avatars",
      );

      expect(result.filename).toBe("avatar.png");
      expect(result.path).toBe("images/avatars/");
    });
  });

  describe("getMetadata", () => {
    it("should return metadata for an existing file", async () => {
      const uploaded = await httpUpload(
        token,
        "meta test",
        "meta.txt",
        "text/plain",
      );

      const meta: BazaarFile | null = await filesApi(client).getMetadata(
        uploaded.id,
      );

      expect(meta).not.toBeNull();
      expect(meta!.id).toBe(uploaded.id);
      expect(meta!.filename).toBe("meta.txt");
      expect(meta!.size).toBe(uploaded.size);
    });

    it("should return null for a non-existent file", async () => {
      const meta = await filesApi(client).getMetadata("nonexistent-id");
      expect(meta).toBeNull();
    });
  });

  describe("getUrl", () => {
    it("should give a URL that works without the auth header", async () => {
      const c = await createTestClient();
      const uploaded = await httpUpload(
        localStorage.getItem("bazaar_token")!,
        "by url",
        "url.txt",
        "text/plain",
      );

      const url: string = await filesApi(c).getUrl(uploaded.id);
      expect(
        url.startsWith(`${BAZAAR_URI}/sdk-api/v1/files/${uploaded.id}?`),
      ).toBe(true);
      expect(await filesApi(c).getUrl(uploaded.id)).toBe(url);

      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("by url");
      expect(res.headers.get("content-disposition")).toContain("attachment");

      const part = await fetch(url, { headers: { Range: "bytes=3-5" } });
      expect(part.status).toBe(206);
      expect(await part.text()).toBe("url");
    });

    it("should refuse an expiry past 24 hours", async () => {
      const c = await createTestClient();
      const uploaded = await httpUpload(
        localStorage.getItem("bazaar_token")!,
        "x",
        "x.txt",
        "text/plain",
      );
      await expect(
        filesApi(c).getUrl(uploaded.id, { expiresIn: 24 * 60 * 60 + 1 }),
      ).rejects.toThrow("expiresIn");
    });

    it("should reject for a missing file", async () => {
      const c = await createTestClient();
      await expect(filesApi(c).getUrl("no-such-file")).rejects.toMatchObject({
        type: ErrorTypes.FileDoesNotExist,
      });
    });

    it("should work through a context until the grant is removed", async () => {
      const owner = await createTestClient({ name: "Owner" });
      const uploaded = await httpUpload(
        localStorage.getItem("bazaar_token")!,
        "shared",
        "shared.txt",
        "text/plain",
      );
      // Last: a context logs in with the token in localStorage
      const reader = await createTestClient({ name: "Reader" });
      const permission = await owner.bzr.permissions.create({
        collectionName: "_files",
        granteeType: GranteeType.USER,
        granteeId: reader.userId,
        types: [PermissionType.READ],
      } as never);

      const ctx = await reader.bzr.createContext({ ownerId: owner.userId });
      const url = await ctx.files.getUrl(uploaded.id);
      expect(new URL(url).searchParams.get("ownerId")).toBe(owner.userId);
      expect(await (await fetch(url)).text()).toBe("shared");

      await owner.bzr.permissions.delete(permission.id);

      const refused = await fetch(url);
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { message: string }).message).toBe(
        "No (read) permissions set for this user and this collection (_files)",
      );
      await expect(ctx.files.getUrl(uploaded.id)).rejects.toMatchObject({
        type: ErrorTypes.NoPermission,
      });
    });
  });

  describe("list", () => {
    it("should list files and directories with depth one and all", async () => {
      const c = await createTestClient();
      const cToken = localStorage.getItem("bazaar_token")!;
      const f = filesApi(c);

      // Build a directory structure:
      //   root.txt           (path: "")
      //   docs/readme.md     (path: "docs")
      //   docs/guide.txt     (path: "docs")
      //   docs/api/spec.json (path: "docs/api")
      //   images/logo.png    (path: "images")
      await httpUpload(cToken, "root", "root.txt", "text/plain");
      await httpUpload(cToken, "readme", "readme.md", "text/plain", "docs");
      await httpUpload(cToken, "guide", "guide.txt", "text/plain", "docs");
      await httpUpload(
        cToken,
        "spec",
        "spec.json",
        "application/json",
        "docs/api",
      );
      await httpUpload(cToken, "logo", "logo.png", "image/png", "images");

      // depth: "one" at docs/ — direct files + immediate subdirectories
      const docsOne: FileListResult = await f.list({
        path: "docs/",
        depth: "one",
      });
      expect(docsOne.files.map((f) => f.filename).sort()).toEqual([
        "guide.txt",
        "readme.md",
      ]);
      expect(docsOne.files).toHaveLength(2);
      for (const file of docsOne.files) {
        expect(file.path).toBe("docs/");
      }
      expect(docsOne.directories).toEqual(["api/"]);

      // depth: "all" at docs/ — all recursive files, no directories
      const docsAll: FileListResult = await f.list({
        path: "docs/",
        depth: "all",
      });
      expect(docsAll.files.map((f) => f.filename).sort()).toEqual([
        "guide.txt",
        "readme.md",
        "spec.json",
      ]);
      expect(
        docsAll.files
          .map((f) => ({ filename: f.filename, path: f.path }))
          .sort((a, b) => a.filename.localeCompare(b.filename)),
      ).toEqual([
        { filename: "guide.txt", path: "docs/" },
        { filename: "readme.md", path: "docs/" },
        { filename: "spec.json", path: "docs/api/" },
      ]);
      expect(docsAll.directories).toEqual([]);

      // depth: "one" at root — root-level files + immediate subdirectories
      const rootOne: FileListResult = await f.list({ depth: "one" });
      expect(rootOne.files.map((f) => f.filename)).toEqual(["root.txt"]);
      expect(rootOne.files[0].path).toBe("");
      expect(rootOne.directories.sort()).toEqual(["docs/", "images/"]);

      // depth: "all" at root — all files, no directories
      const rootAll: FileListResult = await f.list({ depth: "all" });
      expect(rootAll.files.map((f) => f.filename).sort()).toEqual([
        "guide.txt",
        "logo.png",
        "readme.md",
        "root.txt",
        "spec.json",
      ]);
      expect(
        rootAll.files
          .map((f) => ({ filename: f.filename, path: f.path }))
          .sort((a, b) => a.filename.localeCompare(b.filename)),
      ).toEqual([
        { filename: "guide.txt", path: "docs/" },
        { filename: "logo.png", path: "images/" },
        { filename: "readme.md", path: "docs/" },
        { filename: "root.txt", path: "" },
        { filename: "spec.json", path: "docs/api/" },
      ]);
      expect(rootAll.directories).toEqual([]);
    });
  });

  describe("upload limits", () => {
    it("should reject files larger than 10 MB", async () => {
      const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
      await expect(
        httpUpload(token, oversized, "big.bin", "application/octet-stream"),
      ).rejects.toThrow(/413/);
    });
  });

  describe("download", () => {
    it("should download file content matching the upload", async () => {
      const content = "download test content";
      const uploaded = await httpUpload(
        token,
        content,
        "download.txt",
        "text/plain",
      );

      const downloaded = await httpDownload(token, uploaded.id);
      expect(downloaded.data.toString()).toBe(content);
      expect(downloaded.contentType).toContain("text/plain");
    });
  });

  describe("replace", () => {
    it("should replace file content and update metadata", async () => {
      const uploaded = await httpUpload(
        token,
        "original",
        "replace.txt",
        "text/plain",
      );

      const replaced = await httpReplace(
        token,
        uploaded.id,
        "replaced content",
        "replace.txt",
        "application/octet-stream",
      );

      expect(replaced.id).toBe(uploaded.id);
      expect(replaced.size).toBe(16);
      expect(replaced.contentType).toBe("application/octet-stream");

      // Verify download returns new content
      const downloaded = await httpDownload(token, uploaded.id);
      expect(downloaded.data.toString()).toBe("replaced content");
    });
  });

  describe("delete", () => {
    it("should delete a file", async () => {
      const uploaded = await httpUpload(
        token,
        "delete me",
        "todelete.txt",
        "text/plain",
      );

      const result: BazaarMessage = await filesApi(client).delete(uploaded.id);
      expect(result.message).toBe("Deleted");

      const meta = await filesApi(client).getMetadata(uploaded.id);
      expect(meta).toBeNull();
    });
  });

  describe("onProgress", () => {
    it("should fire onProgress during upload", async () => {
      const events: TransferProgress[] = [];
      const content = "progress upload test content";
      const blob = new Blob([content], { type: "text/plain" });

      const result = await filesApi(client).upload(blob, {
        filename: "progress-upload.txt",
        onProgress: (e: TransferProgress) => events.push({ ...e }),
      });

      expect(result.id).toBeDefined();
      expect(result.filename).toBe("progress-upload.txt");
      expect(events.length).toBeGreaterThanOrEqual(1);

      // loaded should be monotonically non-decreasing
      for (let i = 1; i < events.length; i++) {
        expect(events[i].loaded).toBeGreaterThanOrEqual(events[i - 1].loaded);
      }

      // Final loaded should be > 0
      expect(events[events.length - 1].loaded).toBeGreaterThan(0);
    });

    it("should fire onProgress during download", async () => {
      const content = "progress download test content";
      const uploaded = await httpUpload(
        token,
        content,
        "progress-download.txt",
        "text/plain",
      );

      const events: { loaded: number; total: number | undefined }[] = [];
      const downloaded = await httpDownload(token, uploaded.id, (e) =>
        events.push({ ...e }),
      );

      expect(downloaded.data.toString()).toBe(content);
      expect(events.length).toBeGreaterThanOrEqual(1);

      const last = events[events.length - 1];
      expect(last.loaded).toBe(content.length);

      if (last.total !== undefined) {
        expect(last.total).toBe(content.length);
      }

      // loaded should be monotonically non-decreasing
      for (let i = 1; i < events.length; i++) {
        expect(events[i].loaded).toBeGreaterThanOrEqual(events[i - 1].loaded);
      }
    });

    it("should fire onProgress during replace", async () => {
      const originalBlob = new Blob(["original content"], {
        type: "text/plain",
      });
      // Upload via SDK with onProgress (uses XHR, which works in jsdom)
      const uploaded = await filesApi(client).upload(originalBlob, {
        filename: "progress-replace.txt",
        onProgress: () => {},
      });

      const events: TransferProgress[] = [];
      const newContent = "replaced progress content";
      const newBlob = new Blob([newContent], { type: "text/plain" });

      const result = await filesApi(client).replace(uploaded.id, newBlob, {
        onProgress: (e: TransferProgress) => events.push({ ...e }),
      });

      expect(result.id).toBe(uploaded.id);
      expect(events.length).toBeGreaterThanOrEqual(1);

      // loaded should be monotonically non-decreasing
      for (let i = 1; i < events.length; i++) {
        expect(events[i].loaded).toBeGreaterThanOrEqual(events[i - 1].loaded);
      }

      // Final loaded should be > 0
      expect(events[events.length - 1].loaded).toBeGreaterThan(0);
    });
  });

  describe("subscribePath", () => {
    it("should fire onAdd when a file is uploaded", async () => {
      const c = await createTestClient();
      const cToken = localStorage.getItem("bazaar_token")!;
      const f = filesApi(c);

      // Upload a file first to ensure the _files collection exists
      await httpUpload(cToken, "seed", "seed.txt", "text/plain");

      const { promise, resolve } = waitFor<BazaarFile>();

      const unsub = await f.subscribePath(
        {},
        { onAdd: (file: BazaarFile) => resolve(file) },
      );

      await httpUpload(cToken, "sub test", "sub.txt", "text/plain");

      const added = await promise;
      expect(added.filename).toBe("sub.txt");

      await unsub();
    });
  });

  describe("errors", () => {
    it("a refused download says so", async () => {
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const other = await createTestClient();
      const file = await other.bzr.files.upload(new Blob(["mine"]), {
        filename: "mine.txt",
        onProgress: () => {},
      });
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const ctx = await client.bzr.createContext({ ownerId: other.userId });

      const error = await ctx.files.download(file.id).catch((e: unknown) => e);
      expect(isNoPermissionError(error)).toBe(true);
      expect((error as Error).message).toContain("No (read) permissions");
    });

    it("a refused upload says so", async () => {
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const other = await createTestClient();
      // Their DB exists once they've written to it
      await other.bzr.collections.create("notes");
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const ctx = await client.bzr.createContext({ ownerId: other.userId });

      const error = await ctx.files
        .upload(new Blob(["x"]), { onProgress: () => {} })
        .catch((e: unknown) => e);
      expect(isNoPermissionError(error)).toBe(true);
    });

    it("a missing file says so", async () => {
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const error = (await client.bzr.files
        .download("no-such-file")
        .catch((e: unknown) => e)) as BazaarError;
      expect(error).toBeInstanceOf(BazaarError);
      expect(error.type).toBe(ErrorTypes.FileDoesNotExist);
    });

    it("too large a file is a bad request", async () => {
      localStorage.setItem("bazaar_token", client.auth.accessToken);
      const error = (await client.bzr.files
        .upload(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), {
          onProgress: () => {},
        })
        .catch((e: unknown) => e)) as BazaarError;
      expect(error.type).toBe(ErrorTypes.BadRequest);
      expect(error.message).toContain("10 MB");
    });
  });

  describe("custom metadata", () => {
    const upload = (metadata?: FileMetadata, c: TestClient = client) => {
      localStorage.setItem("bazaar_token", c.auth.accessToken);
      return c.bzr.files.upload(new Blob(["art"]), {
        filename: "art.png",
        ...(metadata === undefined ? {} : { metadata }),
        onProgress: () => {},
      });
    };

    it("is stored on upload, and shown with the file", async () => {
      const file = await upload({ tiers: ["t1"], caption: "Sunset" });
      expect(file.metadata).toEqual({ tiers: ["t1"], caption: "Sunset" });
      expect((await client.bzr.files.getMetadata(file.id))?.metadata).toEqual({
        tiers: ["t1"],
        caption: "Sunset",
      });
    });

    it("is absent without any", async () => {
      const file = await upload();
      expect(file).not.toHaveProperty("metadata");
    });

    it("must be a small object", async () => {
      const refused = async (metadata: unknown) =>
        (await upload(metadata as FileMetadata).catch(
          (e: unknown) => e,
        )) as BazaarError;
      expect((await refused(["a"])).type).toBe(ErrorTypes.BadRequest);
      const big = await refused({ a: "x".repeat(5000) });
      expect(big.type).toBe(ErrorTypes.BadRequest);
      expect(big.message).toContain("4 KB");
    });

    it("updates as a whole, and survives replacing the content", async () => {
      const file = await upload({ tiers: ["t1"], caption: "Sunset" });
      const updated = await client.bzr.files.updateMetadata(file.id, {
        tiers: ["t2"],
      });
      expect(updated.metadata).toEqual({ tiers: ["t2"] });
      expect(updated.filename).toBe("art.png");

      const replaced = await client.bzr.files.replace(
        file.id,
        new Blob(["new art"]),
        { onProgress: () => {} },
      );
      expect(replaced.metadata).toEqual({ tiers: ["t2"] });
    });

    it("updating a missing file says so", async () => {
      const error = (await client.bzr.files
        .updateMetadata("no-such-file", {})
        .catch((e: unknown) => e)) as BazaarError;
      expect(error.type).toBe(ErrorTypes.FileDoesNotExist);
    });

    it("permission filters can use it", async () => {
      const owner = await createTestClient();
      const fan = await createTestClient();
      localStorage.setItem("bazaar_token", owner.auth.accessToken);
      await owner.bzr.permissions.create({
        collectionName: "_files",
        granteeType: GranteeType.ANY,
        types: [PermissionType.READ],
        filter: { "metadata.fans": { $contains: "$user" } },
      });
      const forFan = await upload({ fans: [fan.userId] }, owner);
      const forOthers = await upload({ fans: ["someone"] }, owner);

      localStorage.setItem("bazaar_token", fan.auth.accessToken);
      const ctx = await fan.bzr.createContext({ ownerId: owner.userId });
      expect((await ctx.files.list()).files.map((f) => f.id)).toEqual([
        forFan.id,
      ]);
      expect((await ctx.files.download(forFan.id)).size).toBe(3);
      const error = await ctx.files
        .download(forOthers.id)
        .catch((e: unknown) => e);
      expect(isNoPermissionError(error)).toBe(true);

      // Taking the fan off closes it again
      localStorage.setItem("bazaar_token", owner.auth.accessToken);
      await owner.bzr.files.updateMetadata(forFan.id, { fans: [] });
      localStorage.setItem("bazaar_token", fan.auth.accessToken);
      expect((await ctx.files.list()).files).toEqual([]);
    });
  });
});
