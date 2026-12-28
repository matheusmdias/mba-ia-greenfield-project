import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueViolationOnColumn } from '../common/database/postgres-errors';
import {
  Video,
  VideoStatus,
  type VideoMetadata,
} from './entities/video.entity';
import { generateVideoSlug } from './video-slug.util';
import {
  VIDEO_ERROR_MESSAGE_MAX_LENGTH,
  VIDEO_SLUG_MAX_ATTEMPTS,
} from './videos.constants';

export interface NewVideoDraft {
  id: string;
  channelId: string;
  title: string;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  videoKey: string;
  uploadId: string;
}

export interface VideoProcessingResult {
  durationSeconds: number | null;
  metadata: VideoMetadata;
  thumbnailKey: string;
}

/** Columns that may change together with a status transition. */
export type VideoTransitionChanges = Partial<Pick<Video, 'upload_id'>>;

const SLUG_COLUMN = 'slug';

/**
 * Persistence of videos. Every status change is a conditional
 * `UPDATE ... WHERE id = :id AND status = :from`, so concurrent actors (API and
 * worker) never overwrite each other's transition (phase-03-videos/TD-08).
 */
@Injectable()
export class VideosRepository {
  constructor(
    @InjectRepository(Video)
    private readonly repository: Repository<Video>,
  ) {}

  async createDraft(data: NewVideoDraft): Promise<Video> {
    let lastCollision: unknown;
    for (let attempt = 0; attempt < VIDEO_SLUG_MAX_ATTEMPTS; attempt++) {
      try {
        return await this.repository.save(
          this.repository.create({
            id: data.id,
            slug: generateVideoSlug(),
            channel_id: data.channelId,
            title: data.title,
            original_filename: data.originalFilename,
            content_type: data.contentType,
            size_bytes: data.sizeBytes,
            status: VideoStatus.DRAFT,
            video_key: data.videoKey,
            upload_id: data.uploadId,
          }),
        );
      } catch (error) {
        if (!isUniqueViolationOnColumn(error, SLUG_COLUMN)) throw error;
        lastCollision = error;
      }
    }
    throw lastCollision;
  }

  /** Owner-scoped lookup: a video of another channel is indistinguishable from a missing one (phase-03-videos/TD-11). */
  async findOwnedBySlug(slug: string, userId: string): Promise<Video | null> {
    return this.repository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.slug = :slug', { slug })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();
  }

  async findById(id: string): Promise<Video | null> {
    return this.repository.findOneBy({ id });
  }

  async transitionStatus(
    id: string,
    from: VideoStatus,
    to: VideoStatus,
    changes: VideoTransitionChanges = {},
  ): Promise<boolean> {
    const result = await this.repository.update(
      { id, status: from },
      { ...changes, status: to },
    );
    return (result.affected ?? 0) > 0;
  }

  async markReady(id: string, result: VideoProcessingResult): Promise<boolean> {
    const update = await this.repository.update(
      { id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: result.durationSeconds,
        metadata: result.metadata,
        thumbnail_key: result.thumbnailKey,
        processed_at: () => 'CURRENT_TIMESTAMP',
        error_message: null,
      },
    );
    return (update.affected ?? 0) > 0;
  }

  async markError(
    id: string,
    from: VideoStatus,
    message: string,
  ): Promise<boolean> {
    const update = await this.repository.update(
      { id, status: from },
      {
        status: VideoStatus.ERROR,
        error_message: message.slice(0, VIDEO_ERROR_MESSAGE_MAX_LENGTH),
        upload_id: null,
      },
    );
    return (update.affected ?? 0) > 0;
  }
}
