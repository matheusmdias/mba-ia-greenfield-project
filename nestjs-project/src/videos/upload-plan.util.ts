import { UPLOAD_PART_SIZE_BYTES } from './videos.constants';

export interface PlannedPart {
  partNumber: number;
  sizeBytes: number;
}

export interface UploadPlan {
  partSize: number;
  partCount: number;
  parts: PlannedPart[];
}

/**
 * Splits a declared size into fixed 64 MiB parts; only the last part may be
 * smaller (phase-03-videos/TD-02). Each part URL signs its exact size.
 */
export function planUpload(sizeBytes: number): UploadPlan {
  const partSize = UPLOAD_PART_SIZE_BYTES;
  const partCount = Math.max(1, Math.ceil(sizeBytes / partSize));
  const parts = Array.from({ length: partCount }, (_, index) => ({
    partNumber: index + 1,
    sizeBytes:
      index === partCount - 1 ? sizeBytes - partSize * index : partSize,
  }));
  return { partSize, partCount, parts };
}
