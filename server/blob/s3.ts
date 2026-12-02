import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import type { BlobStore } from "./types.ts";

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
        const status = (e as { $metadata?: { httpStatusCode?: number } })
          .$metadata?.httpStatusCode;
        if (status === 412) return false;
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

    async delete(key: string): Promise<void> {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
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
