import type { VideoMetadata, VideoStatus } from './entities/video.entity';

/** Body of `POST /videos` (validated by `CreateVideoDto`). */
export interface CreateVideoInput {
  title?: string;
  filename: string;
  size_bytes: number;
  content_type: string;
}

/** API representation of a video (see `### API Contracts`). */
export interface VideoView {
  id: string;
  slug: string;
  title: string;
  status: VideoStatus;
  original_filename: string;
  content_type: string;
  size_bytes: number;
  duration_seconds: number | null;
  metadata: VideoMetadata | null;
  thumbnail_url: string | null;
  error_message: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UploadedPartView {
  part_number: number;
  etag: string;
  size: number;
}

export interface PresignedPartView {
  part_number: number;
  url: string;
}

export interface UploadSessionView {
  part_size: number;
  part_count: number;
  expires_at: Date;
  uploaded_parts: UploadedPartView[];
  parts: PresignedPartView[];
}

export interface CreatedVideoView extends VideoView {
  upload: UploadSessionView;
}

/** Item of the body of `POST /videos/{slug}/upload/complete`. */
export interface CompletedPartInput {
  part_number: number;
  etag: string;
}

/** Payload of the `process-video` job. */
export interface ProcessVideoJobData {
  videoId: string;
}

/** Presigned storage URL returned by the stream and download routes (phase-03-videos/TD-10). */
export interface MediaUrlView {
  url: string;
  expires_at: Date;
}
