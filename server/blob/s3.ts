import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  CopyObjectCommand,
} from "@aws-sdk/client-s3";
import fs from "node:fs";
import { Readable } from "node:stream";
import type { BlobEntry, BlobStore } from "./types.ts";

export interface S3BlobStoreOptions {
  bucket: string;
  region?: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

/**
 * S3-compatible BlobStore for production use.
 * Works with AWS S3, MinIO, Cloudflare R2, etc.
 */
export function getS3BlobStore(opts: S3BlobStoreOptions): BlobStore {
  const client = new S3Client({
    region: opts.region ?? "us-east-1",
    ...(opts.endpoint != null && opts.endpoint !== ""
      ? { endpoint: opts.endpoint }
      : {}),
    ...(opts.accessKeyId != null &&
    opts.accessKeyId !== "" &&
    opts.secretAccessKey != null &&
    opts.secretAccessKey !== ""
      ? {
          credentials: {
            accessKeyId: opts.accessKeyId,
            secretAccessKey: opts.secretAccessKey,
          },
        }
      : {}),
    forcePathStyle: opts.endpoint != null && opts.endpoint !== "",
  });

  const bucket = opts.bucket;

  const status = (e: unknown): number | undefined =>
    (e as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;

  const list = async (prefix: string): Promise<BlobEntry[]> => {
    const entries: BlobEntry[] = [];
    let token: string | undefined;
    do {
      const resp = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const o of resp.Contents ?? []) {
        if (o.Key == null) continue;
        entries.push({
          key: o.Key,
          size: o.Size ?? 0,
          lastModified: o.LastModified ?? new Date(0),
        });
      }
      token =
        resp.IsTruncated === true ? resp.NextContinuationToken : undefined;
    } while (token != null);
    return entries;
  };

  return {
    async put(
      key: string,
      data: Buffer,
      contentType: string,
      meta?: Record<string, unknown>,
    ): Promise<void> {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: data,
          ContentType: contentType,
          Metadata: meta ? { "x-bzr-meta": JSON.stringify(meta) } : undefined,
        }),
      );
    },

    async putFile(key: string, file: string, contentType: string) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: fs.createReadStream(file),
          ContentLength: fs.statSync(file).size,
          ContentType: contentType,
        }),
      );
    },

    async putIfAbsent(
      key: string,
      data: Buffer,
      contentType: string,
    ): Promise<boolean> {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: data,
            ContentType: contentType,
            IfNoneMatch: "*",
          }),
        );
        return true;
      } catch (e: unknown) {
        if (status(e) === 412) return false;
        throw e;
      }
    },

    async get(
      key: string,
    ): Promise<{ data: Buffer; contentType: string } | null> {
      try {
        const resp = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
        );
        const body = await resp.Body?.transformToByteArray();
        if (!body) return null;
        return {
          data: Buffer.from(body),
          contentType: resp.ContentType ?? "application/octet-stream",
        };
      } catch (e: unknown) {
        if (
          typeof e === "object" &&
          e !== null &&
          "name" in e &&
          (e as { name: string }).name === "NoSuchKey"
        ) {
          return null;
        }
        throw e;
      }
    },

    async getStream(key, range) {
      const start = range?.start ?? 0;
      try {
        const resp = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
            Range:
              range != null
                ? `bytes=${range.start}-${range.end ?? ""}`
                : undefined,
          }),
        );
        if (resp.Body == null) return null;
        const length = resp.ContentLength ?? 0;
        // "bytes 0-99/1234" on a range answer
        const total = /\/(\d+)$/.exec(resp.ContentRange ?? "")?.[1];
        return {
          body: resp.Body as Readable,
          contentType: resp.ContentType ?? "application/octet-stream",
          size: total != null ? Number(total) : length,
          start,
          end: start + length - 1,
          etag: resp.ETag ?? "",
        };
      } catch (e: unknown) {
        if ((e as { name?: string }).name === "NoSuchKey") return null;
        // Range starts past the end: nothing to send, but say the size
        if (status(e) === 416) {
          const head = await client
            .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
            .catch((he: unknown) => {
              if (status(he) === 404) return null;
              throw he;
            });
          if (head == null) return null;
          return {
            body: Readable.from([]),
            contentType: head.ContentType ?? "application/octet-stream",
            size: head.ContentLength ?? 0,
            start,
            end: start - 1,
            etag: head.ETag ?? "",
          };
        }
        throw e;
      }
    },

    async copy(from: string, to: string): Promise<boolean> {
      try {
        // Metadata and content type go along
        await client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: to,
            CopySource: `${bucket}/${from.split("/").map(encodeURIComponent).join("/")}`,
          }),
        );
        return true;
      } catch (e: unknown) {
        if ((e as { name?: string }).name === "NoSuchKey" || status(e) === 404)
          return false;
        throw e;
      }
    },

    async delete(key: string): Promise<void> {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async deletePrefix(prefix: string): Promise<number> {
      if (prefix === "") throw new Error("deletePrefix: empty prefix");
      const keys = (await list(prefix)).map((e) => e.key);
      // DeleteObjects takes at most 1000 keys
      for (let i = 0; i < keys.length; i += 1000) {
        const resp = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
        );
        const [first, ...rest] = resp.Errors ?? [];
        if (first != null)
          throw new Error(
            `deletePrefix: ${rest.length + 1} not deleted, first ${first.Key}: ${first.Code}`,
          );
      }
      return keys.length;
    },

    async list(prefix: string): Promise<BlobEntry[]> {
      return list(prefix);
    },

    async exists(key: string): Promise<boolean> {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch {
        return false;
      }
    },
  };
}
