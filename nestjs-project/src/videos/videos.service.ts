import { randomUUID } from 'crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ChannelsService } from '../channels/channels.service';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { StorageService, type UploadedPart } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { planUpload } from './upload-plan.util';
import {
  MEDIA_URL_TTL_SECONDS,
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  UPLOAD_URL_TTL_SECONDS,
  VIDEO_PROCESSING_QUEUE,
  VIDEO_STORAGE_KEYS,
} from './videos.constants';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  InvalidVideoStatusException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from './videos.exceptions';
import { VideosRepository } from './videos.repository';
import type {
  CompletedPartInput,
  CreateVideoInput,
  CreatedVideoView,
  MediaUrlView,
  ProcessVideoJobData,
  UploadSessionView,
  VideoView,
} from './videos.types';

const TITLE_MAX_LENGTH = 100;

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    private readonly videosRepository: VideosRepository,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * Pre-registers the video as a draft in the user's channel and opens the
   * multipart upload; the bytes go straight to the storage through the
   * returned part URLs (phase-03-videos/TD-02, TD-04, TD-09).
   */
  async createDraft(
    userId: string,
    input: CreateVideoInput,
  ): Promise<CreatedVideoView> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const id = randomUUID();
    const videoKey = VIDEO_STORAGE_KEYS.original(id);
    const uploadId = await this.storageService.createMultipartUpload(
      videoKey,
      input.content_type,
    );

    let video: Video;
    try {
      video = await this.videosRepository.createDraft({
        id,
        channelId: channel.id,
        title: input.title ?? deriveTitle(input.filename),
        originalFilename: input.filename,
        contentType: input.content_type,
        sizeBytes: input.size_bytes,
        videoKey,
        uploadId,
      });
    } catch (error) {
      await this.abortOrphanUpload(videoKey, uploadId);
      throw error;
    }

    return {
      ...(await this.toView(video)),
      upload: await this.buildUploadSession(video, uploadId, []),
    };
  }

  /** Resume: lists the parts already received and re-signs only the pending ones. */
  async getUploadSession(
    userId: string,
    slug: string,
  ): Promise<UploadSessionView> {
    const video = await this.findOwnedVideo(userId, slug);
    if (video.status !== VideoStatus.DRAFT || video.upload_id === null) {
      throw new InvalidVideoStatusException(
        'The upload can only be resumed while the video is a draft with an open multipart upload',
      );
    }

    let uploadedParts: UploadedPart[];
    try {
      uploadedParts = await this.storageService.listUploadedParts(
        video.video_key,
        video.upload_id,
      );
    } catch (error) {
      if (error instanceof StorageUploadNotFoundError) {
        throw new InvalidVideoStatusException(
          'The multipart upload of this video is no longer open',
        );
      }
      throw error;
    }

    return this.buildUploadSession(video, video.upload_id, uploadedParts);
  }

  /**
   * Closes the multipart upload, checks the stored object and hands the video
   * to the worker (phase-03-videos/TD-03). Idempotent: when a previous attempt
   * already closed the multipart upload, it resumes from the object check.
   */
  async completeUpload(
    userId: string,
    slug: string,
    parts: CompletedPartInput[],
  ): Promise<VideoView> {
    const video = await this.findOwnedVideo(userId, slug);
    if (video.status !== VideoStatus.DRAFT) {
      throw new InvalidVideoStatusException(
        'Only a draft video can have its upload completed',
      );
    }

    await this.closeMultipartUpload(video, parts);
    await this.ensureStoredSizeMatches(video);

    const started = await this.videosRepository.transitionStatus(
      video.id,
      VideoStatus.DRAFT,
      VideoStatus.PROCESSING,
      { upload_id: null },
    );
    if (!started) {
      throw new InvalidVideoStatusException('The video is no longer a draft');
    }
    // Read before enqueueing, so the response reflects this transition and
    // never races with the worker.
    const processing = await this.findVideoById(video.id);

    await this.enqueueProcessing(video);
    return this.toView(processing);
  }

  async getVideo(userId: string, slug: string): Promise<VideoView> {
    return this.toView(await this.findOwnedVideo(userId, slug));
  }

  /**
   * Presigned GET of the original file: the player sends `Range` requests
   * straight to the storage, which answers `206 Partial Content`
   * (phase-03-videos/TD-10).
   */
  async getStreamUrl(userId: string, slug: string): Promise<MediaUrlView> {
    const video = await this.findReadyVideo(userId, slug);
    return this.presignMedia(video.video_key);
  }

  /** Same object, served with `Content-Disposition: attachment` (phase-03-videos/TD-10). */
  async getDownloadUrl(userId: string, slug: string): Promise<MediaUrlView> {
    const video = await this.findReadyVideo(userId, slug);
    return this.presignMedia(video.video_key, video.original_filename);
  }

  private async closeMultipartUpload(
    video: Video,
    parts: CompletedPartInput[],
  ): Promise<void> {
    if (video.upload_id === null) return;
    try {
      await this.storageService.completeMultipartUpload(
        video.video_key,
        video.upload_id,
        parts.map((part) => ({
          partNumber: part.part_number,
          etag: part.etag,
        })),
      );
    } catch (error) {
      if (error instanceof StorageInvalidPartsError) {
        throw new InvalidUploadPartsException(
          'The parts do not match the parts received by the storage',
        );
      }
      // NoSuchUpload: a previous attempt may have closed the upload already;
      // the object check below decides.
      if (!(error instanceof StorageUploadNotFoundError)) throw error;
    }
  }

  private async ensureStoredSizeMatches(video: Video): Promise<void> {
    const stored = await this.storageService.headObject(video.video_key);
    if (stored === null) {
      throw new InvalidUploadPartsException(
        'The uploaded object was not found in the storage',
      );
    }
    if (stored.size !== video.size_bytes) {
      await this.storageService.deleteObject(video.video_key);
      await this.videosRepository.markError(
        video.id,
        VideoStatus.DRAFT,
        `Uploaded object has ${stored.size} bytes, declared ${video.size_bytes}`,
      );
      throw new UploadSizeMismatchException(video.size_bytes, stored.size);
    }
  }

  /** Compensation: a job that could not be enqueued returns the video to draft so the client can retry. */
  private async enqueueProcessing(video: Video): Promise<void> {
    try {
      await this.processingQueue.add(
        PROCESS_VIDEO_JOB,
        { videoId: video.id },
        { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
      );
    } catch (error) {
      await this.revertToDraft(video);
      throw error;
    }
  }

  private async revertToDraft(video: Video): Promise<void> {
    try {
      await this.videosRepository.transitionStatus(
        video.id,
        VideoStatus.PROCESSING,
        VideoStatus.DRAFT,
        { upload_id: video.upload_id },
      );
    } catch (revertError) {
      this.logger.error(
        `Could not return video ${video.id} to draft after a failed enqueue`,
        revertError instanceof Error ? revertError.stack : String(revertError),
      );
    }
  }

  private async findVideoById(id: string): Promise<Video> {
    const video = await this.videosRepository.findById(id);
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async findReadyVideo(userId: string, slug: string): Promise<Video> {
    const video = await this.findOwnedVideo(userId, slug);
    if (video.status !== VideoStatus.READY) {
      throw new InvalidVideoStatusException(
        `The video is not ready (current status: ${video.status})`,
      );
    }
    return video;
  }

  private async presignMedia(
    key: string,
    downloadFilename?: string,
  ): Promise<MediaUrlView> {
    const expiresAt = new Date(Date.now() + MEDIA_URL_TTL_SECONDS * 1000);
    const url = await this.storageService.presignGetObject(key, {
      audience: 'public',
      expiresIn: MEDIA_URL_TTL_SECONDS,
      downloadFilename,
    });
    return { url, expires_at: expiresAt };
  }

  private async findOwnedVideo(userId: string, slug: string): Promise<Video> {
    const video = await this.videosRepository.findOwnedBySlug(slug, userId);
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async buildUploadSession(
    video: Video,
    uploadId: string,
    uploadedParts: UploadedPart[],
  ): Promise<UploadSessionView> {
    const plan = planUpload(video.size_bytes);
    const uploadedNumbers = new Set(uploadedParts.map((p) => p.partNumber));
    const expiresAt = new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000);
    const parts = await Promise.all(
      plan.parts
        .filter((part) => !uploadedNumbers.has(part.partNumber))
        .map(async (part) => ({
          part_number: part.partNumber,
          url: await this.storageService.presignUploadPart(
            video.video_key,
            uploadId,
            part.partNumber,
            part.sizeBytes,
            UPLOAD_URL_TTL_SECONDS,
          ),
        })),
    );
    return {
      part_size: plan.partSize,
      part_count: plan.partCount,
      expires_at: expiresAt,
      uploaded_parts: uploadedParts.map((part) => ({
        part_number: part.partNumber,
        etag: part.etag,
        size: part.size,
      })),
      parts,
    };
  }

  private async toView(video: Video): Promise<VideoView> {
    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      status: video.status,
      original_filename: video.original_filename,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      duration_seconds: video.duration_seconds,
      metadata: video.metadata,
      thumbnail_url:
        video.thumbnail_key === null
          ? null
          : await this.storageService.presignGetObject(video.thumbnail_key, {
              audience: 'public',
              expiresIn: MEDIA_URL_TTL_SECONDS,
            }),
      error_message: video.error_message,
      created_at: video.created_at,
      updated_at: video.updated_at,
    };
  }

  /**
   * Compensation for a failed insert. The caller still receives the original
   * error, so a failing abort is only logged: the storage purges stale
   * incomplete uploads on its own (phase-03-videos/TD-04).
   */
  private async abortOrphanUpload(
    key: string,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (abortError) {
      this.logger.error(
        `Could not abort orphan multipart upload of "${key}"`,
        abortError instanceof Error ? abortError.stack : String(abortError),
      );
    }
  }
}

/** Default title: the file name without its extension, capped at the column size. */
function deriveTitle(filename: string): string {
  const withoutExtension = filename.replace(/\.[^.]*$/, '').trim();
  return (withoutExtension || filename).slice(0, TITLE_MAX_LENGTH);
}
