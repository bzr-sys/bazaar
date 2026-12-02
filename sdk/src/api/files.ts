import type { API } from "./raw.js";
import type {
  BazaarFile,
  BazaarMessage,
  FileListResult,
  FileListOptions,
  FileMetadata,
  SubscribeListener,
  OnProgress,
} from "../types/index.js";

/**
 * High-level files/blob storage API.
 * @beta
 */
export class FilesAPI {
  private api: API;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API) {
    this.api = api;
  }

  /** Upload a new file. */
  async upload(
    file: File | Blob,
    options?: {
      filename?: string;
      path?: string;
      metadata?: FileMetadata;
      onProgress?: OnProgress;
    },
  ): Promise<BazaarFile> {
    const res = await this.api.filesUpload(file, options);
    return res.data;
  }

  /** Replace the binary content of an existing file. */
  async replace(
    fileId: string,
    file: File | Blob,
    options?: { onProgress?: OnProgress },
  ): Promise<BazaarFile> {
    const res = await this.api.filesReplace(fileId, file, options);
    return res.data;
  }

  /** Download a file's binary content. */
  async download(
    fileId: string,
    options?: { onProgress?: OnProgress },
  ): Promise<Blob> {
    return this.api.filesDownload(fileId, options);
  }

  /** Get file metadata by ID. */
  async getMetadata(fileId: string): Promise<BazaarFile | null> {
    const res = await this.api.filesGetMetadata(fileId);
    return res.data;
  }

  /**
   * Get a URL for a file, for `<img src>`, `<video src>` and links, on the
   * server holding it. Good for this user and app, for this file only, and
   * only as long as they may read it.
   * @param options - `expiresIn`: seconds it's good for, at least (default 1
   * hour, at most 24). Repeat calls give the same URL for a while.
   */
  async getUrl(
    fileId: string,
    options?: { expiresIn?: number },
  ): Promise<string> {
    const res = await this.api.filesGetUrl(fileId, options);
    return res.data;
  }

  /** Replace a file's custom metadata. */
  async updateMetadata(
    fileId: string,
    metadata: FileMetadata,
  ): Promise<BazaarFile> {
    const res = await this.api.filesUpdateMetadata(fileId, metadata);
    return res.data;
  }

  /** List files and directories. */
  async list(options?: FileListOptions): Promise<FileListResult> {
    const res = await this.api.filesList(options);
    return res.data;
  }

  /** Delete a file. */
  async delete(fileId: string): Promise<BazaarMessage> {
    return this.api.filesDelete(fileId);
  }

  /** Subscribe to file changes in a path. */
  async subscribePath(
    options: FileListOptions,
    listener: SubscribeListener<BazaarFile>,
  ): Promise<() => Promise<string>> {
    return this.api.filesSubscribePath(options, listener);
  }
}
