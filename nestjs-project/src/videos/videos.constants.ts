/** 10 GiB — upper bound of a single upload (phase-03-videos/TD-02). */
export const MAX_VIDEO_SIZE_BYTES = 10_737_418_240;

/** 64 MiB per multipart part: 10 GiB → 160 parts, far below the 10000-part limit (phase-03-videos/TD-02). */
export const UPLOAD_PART_SIZE_BYTES = 67_108_864;

/** Validity of the presigned part URLs (phase-03-videos/TD-02). */
export const UPLOAD_URL_TTL_SECONDS = 3_600;

/** Validity of the presigned stream, download and thumbnail URLs (phase-03-videos/TD-10). */
export const MEDIA_URL_TTL_SECONDS = 21_600;

/** Insert attempts before a slug collision is surfaced (phase-03-videos/TD-09). */
export const VIDEO_SLUG_MAX_ATTEMPTS = 5;

/** Length of `videos.error_message`. */
export const VIDEO_ERROR_MESSAGE_MAX_LENGTH = 500;

/** Object keys inside the single private bucket (phase-03-videos/TD-04). */
export const VIDEO_STORAGE_KEYS = {
  original: (videoId: string): string => `videos/${videoId}/original`,
  thumbnail: (videoId: string): string => `videos/${videoId}/thumbnail.jpg`,
} as const;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

/** BullMQ queue and job of the processing pipeline (see `### Events/Messages`). */
export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

/**
 * At-least-once delivery: 3 attempts with exponential backoff from 10s; the
 * job id is the video id, so a duplicate enqueue is ignored while the job
 * exists (phase-03-videos/TD-01, TD-08).
 */
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 604_800 },
} as const;
