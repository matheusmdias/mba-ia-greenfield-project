import { Injectable, Logger } from '@nestjs/common';
import { StorageService } from '../../storage/storage.service';
import { Video, VideoStatus } from '../entities/video.entity';
import {
  THUMBNAIL_CONTENT_TYPE,
  VIDEO_STORAGE_KEYS,
} from '../videos.constants';
import { VideosRepository } from '../videos.repository';
import {
  InvalidMediaError,
  PermanentProcessingError,
} from './media-processing.errors';
import { MediaProbeService } from './media-probe.service';

/** Attempt bookkeeping of the BullMQ job being processed. */
export interface ProcessingAttempt {
  /** Attempts finished before the current one (`job.attemptsMade`). */
  attemptsMade: number;
  /** Total attempts allowed (`job.opts.attempts`). */
  maxAttempts: number;
}

/** The thumbnail frame is taken at 10% of the duration (phase-03-videos/TD-07). */
const THUMBNAIL_POSITION_RATIO = 0.1;

/** Validity of the internal URL read by ffprobe/ffmpeg during one attempt. */
const SOURCE_URL_TTL_SECONDS = 3_600;

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosRepository: VideosRepository,
    private readonly storageService: StorageService,
    private readonly mediaProbeService: MediaProbeService,
  ) {}

  /**
   * Extracts duration and metadata, stores the thumbnail and moves the video
   * to `ready`. Idempotent: a missing video or one that is no longer
   * `processing` ends without effect (duplicated job). A permanent failure, or
   * any failure on the last attempt, moves the video to `error`; the error is
   * always propagated so the queue records the attempt (phase-03-videos/TD-08).
   */
  async process(videoId: string, attempt: ProcessingAttempt): Promise<void> {
    const video = await this.videosRepository.findById(videoId);
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: ${video ? `status is ${video.status}` : 'not found'}`,
      );
      return;
    }

    try {
      await this.extractAndStore(video);
    } catch (error) {
      const permanent = error instanceof InvalidMediaError;
      const lastAttempt = attempt.attemptsMade + 1 >= attempt.maxAttempts;
      if (permanent || lastAttempt) {
        await this.videosRepository.markError(
          video.id,
          VideoStatus.PROCESSING,
          describeFailure(error),
        );
      }
      if (permanent) {
        throw new PermanentProcessingError(error.message, { cause: error });
      }
      throw error;
    }
  }

  private async extractAndStore(video: Video): Promise<void> {
    // Read over HTTP Range straight from the storage, without downloading
    // the whole file (phase-03-videos/TD-07).
    const source = await this.storageService.presignGetObject(video.video_key, {
      audience: 'internal',
      expiresIn: SOURCE_URL_TTL_SECONDS,
    });

    const probe = await this.mediaProbeService.probe(source);
    if (!probe.hasVideoStream) {
      throw new InvalidMediaError('The file has no video stream');
    }

    const thumbnailAt =
      probe.durationSeconds === null
        ? 0
        : probe.durationSeconds * THUMBNAIL_POSITION_RATIO;
    const thumbnail = await this.mediaProbeService.extractThumbnail(
      source,
      thumbnailAt,
    );
    const thumbnailKey = VIDEO_STORAGE_KEYS.thumbnail(video.id);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );

    const stored = await this.videosRepository.markReady(video.id, {
      durationSeconds: probe.durationSeconds,
      metadata: probe.metadata,
      thumbnailKey,
    });
    if (!stored) {
      this.logger.warn(
        `Video ${video.id} left processing during the attempt; result discarded`,
      );
    }
  }
}

function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
