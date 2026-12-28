import { S3ServiceException } from '@aws-sdk/client-s3';

const INVALID_PART_ERROR_NAMES = new Set([
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
]);

/** The multipart upload id does not exist (never created, completed or aborted). */
export class StorageUploadNotFoundError extends Error {
  constructor(key: string) {
    super(`Multipart upload not found for object "${key}"`);
    this.name = 'StorageUploadNotFoundError';
  }
}

/** The storage rejected the part list sent to CompleteMultipartUpload. */
export class StorageInvalidPartsError extends Error {
  constructor(key: string, reason: string) {
    super(`Invalid multipart parts for object "${key}": ${reason}`);
    this.name = 'StorageInvalidPartsError';
  }
}

function asS3Error(error: unknown): S3ServiceException | null {
  return error instanceof S3ServiceException ? error : null;
}

export function isNoSuchUploadError(error: unknown): boolean {
  return asS3Error(error)?.name === 'NoSuchUpload';
}

export function isInvalidPartsError(error: unknown): boolean {
  const s3Error = asS3Error(error);
  return s3Error !== null && INVALID_PART_ERROR_NAMES.has(s3Error.name);
}

export function isObjectNotFoundError(error: unknown): boolean {
  const s3Error = asS3Error(error);
  return (
    s3Error !== null &&
    (s3Error.name === 'NotFound' ||
      s3Error.name === 'NoSuchKey' ||
      s3Error.$metadata?.httpStatusCode === 404)
  );
}
