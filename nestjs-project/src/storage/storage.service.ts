import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
  isInvalidPartsError,
  isNoSuchUploadError,
  isObjectNotFoundError,
} from './storage.errors';

export interface UploadedPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface CompletedUploadPart {
  partNumber: number;
  etag: string;
}

export interface StoredObjectInfo {
  size: number;
  contentType?: string;
}

/**
 * `public` URLs are signed against STORAGE_PUBLIC_ENDPOINT (clients outside the
 * Compose network); `internal` URLs against STORAGE_ENDPOINT (API/worker). The
 * host header is part of the SigV4 signature, so the audience must match the
 * consumer (phase-03-videos/TD-04).
 */
export type UrlAudience = 'public' | 'internal';

export interface PresignGetObjectOptions {
  expiresIn: number;
  audience: UrlAudience;
  downloadFilename?: string;
}

type StorageConfig = ConfigType<typeof storageConfig>;

const LIST_PARTS_PAGE_SIZE = 1000;

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly client: S3Client;
  private readonly publicClient: S3Client;
  private readonly bucket: string;

  constructor(@Inject(storageConfig.KEY) config: StorageConfig) {
    this.bucket = config.bucket;
    this.client = StorageService.createClient(config, config.endpoint);
    this.publicClient = StorageService.createClient(
      config,
      config.publicEndpoint,
    );
  }

  onModuleDestroy(): void {
    this.client.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const result = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!result.UploadId) {
      throw new Error(`Storage returned no UploadId for object "${key}"`);
    }
    return result.UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresIn: number,
  ): Promise<string> {
    // ContentLength becomes a signed header: the storage rejects bodies of any
    // other size (phase-03-videos/TD-02).
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: contentLength,
      }),
      { expiresIn },
    );
  }

  async listUploadedParts(
    key: string,
    uploadId: string,
  ): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;
    try {
      for (;;) {
        const page = await this.client.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            MaxParts: LIST_PARTS_PAGE_SIZE,
            PartNumberMarker: marker,
          }),
        );
        for (const part of page.Parts ?? []) {
          if (part.PartNumber !== undefined && part.ETag !== undefined) {
            parts.push({
              partNumber: part.PartNumber,
              etag: part.ETag,
              size: part.Size ?? 0,
            });
          }
        }
        if (!page.IsTruncated || !page.NextPartNumberMarker) break;
        marker = page.NextPartNumberMarker;
      }
    } catch (error) {
      if (isNoSuchUploadError(error)) {
        throw new StorageUploadNotFoundError(key);
      }
      throw error;
    }
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedUploadPart[],
  ): Promise<void> {
    const orderedParts = [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((part) => ({ PartNumber: part.partNumber, ETag: part.etag }));
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: orderedParts },
        }),
      );
    } catch (error) {
      if (isNoSuchUploadError(error)) {
        throw new StorageUploadNotFoundError(key);
      }
      if (isInvalidPartsError(error)) {
        throw new StorageInvalidPartsError(key, (error as Error).name);
      }
      throw error;
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      // Already completed/aborted uploads are the desired end state.
      if (!isNoSuchUploadError(error)) throw error;
    }
  }

  async headObject(key: string): Promise<StoredObjectInfo | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: result.ContentLength ?? 0,
        contentType: result.ContentType,
      };
    } catch (error) {
      if (isObjectNotFoundError(error)) return null;
      throw error;
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async presignGetObject(
    key: string,
    options: PresignGetObjectOptions,
  ): Promise<string> {
    const signer =
      options.audience === 'public' ? this.publicClient : this.client;
    return getSignedUrl(
      signer,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition:
          options.downloadFilename !== undefined
            ? StorageService.attachmentDisposition(options.downloadFilename)
            : undefined,
      }),
      { expiresIn: options.expiresIn },
    );
  }

  private static createClient(
    config: StorageConfig,
    endpoint: string,
  ): S3Client {
    return new S3Client({
      endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      // Default CRC32 checksums would be baked into presigned part URLs and
      // break uploads (phase-03-videos/TD-05).
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private static attachmentDisposition(filename: string): string {
    const asciiFallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(filename).replace(
      /['()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
  }
}
