import { randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoMetadata, VideoStatus } from './entities/video.entity';
import * as slugUtil from './video-slug.util';
import { VIDEO_STORAGE_KEYS } from './videos.constants';
import { NewVideoDraft, VideosRepository } from './videos.repository';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const METADATA: VideoMetadata = {
  format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
  bit_rate: 1_200_000,
  video_codec: 'h264',
  width: 1280,
  height: 720,
  frame_rate: 25,
  audio_codec: 'aac',
  audio_sample_rate: 44100,
  audio_channels: 2,
};

describe('VideosRepository (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videosRepository: VideosRepository;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [VideosRepository],
    }).compile();

    dataSource = module.get(DataSource);
    videosRepository = module.get(VideosRepository);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const suffix = ++counter;
    const user = await dataSource.getRepository(User).save({
      email: `videos_repo_${suffix}@example.com`,
      password: 'hashed',
    });
    return dataSource.getRepository(Channel).save({
      name: `Channel ${suffix}`,
      nickname: `videos_repo_${suffix}`,
      user_id: user.id,
    });
  }

  function draftData(channelId: string): NewVideoDraft {
    const id = randomUUID();
    return {
      id,
      channelId,
      title: 'Holiday trip',
      originalFilename: 'holiday-trip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 5_000_000,
      videoKey: VIDEO_STORAGE_KEYS.original(id),
      uploadId: `upload-${id}`,
    };
  }

  describe('createDraft', () => {
    it('should persist a draft with a generated slug and the given upload id', async () => {
      const channel = await createChannel();
      const data = draftData(channel.id);

      const created = await videosRepository.createDraft(data);
      const persisted = await videoRepository.findOneByOrFail({ id: data.id });

      expect(persisted).toMatchObject({
        id: data.id,
        slug: created.slug,
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
        video_key: `videos/${data.id}/original`,
        upload_id: data.uploadId,
        size_bytes: data.sizeBytes,
      });
    });

    it('should retry with a new slug when the generated one collides', async () => {
      const channel = await createChannel();
      const existing = await videosRepository.createDraft(
        draftData(channel.id),
      );
      const generator = jest
        .spyOn(slugUtil, 'generateVideoSlug')
        .mockReturnValueOnce(existing.slug)
        .mockReturnValueOnce('fresh_slug1');

      const created = await videosRepository.createDraft(draftData(channel.id));

      expect({
        slug: created.slug,
        calls: generator.mock.calls.length,
      }).toEqual({ slug: 'fresh_slug1', calls: 2 });
    });

    it('should surface the collision after the maximum number of attempts', async () => {
      const channel = await createChannel();
      const existing = await videosRepository.createDraft(
        draftData(channel.id),
      );
      jest.spyOn(slugUtil, 'generateVideoSlug').mockReturnValue(existing.slug);

      await expect(
        videosRepository.createDraft(draftData(channel.id)),
      ).rejects.toThrow(/duplicate key/);
    });
  });

  describe('findOwnedBySlug', () => {
    it('should return the video for the owner of the channel', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));

      const found = await videosRepository.findOwnedBySlug(
        created.slug,
        channel.user_id,
      );

      expect(found?.id).toBe(created.id);
    });

    it('should return null for a user who does not own the channel', async () => {
      const owner = await createChannel();
      const other = await createChannel();
      const created = await videosRepository.createDraft(draftData(owner.id));

      const found = await videosRepository.findOwnedBySlug(
        created.slug,
        other.user_id,
      );

      expect(found).toBeNull();
    });
  });

  describe('transitionStatus', () => {
    it('should move draft to processing and apply the extra changes', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));

      const changed = await videosRepository.transitionStatus(
        created.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        { upload_id: null },
      );
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });

      expect({
        changed,
        status: persisted.status,
        uploadId: persisted.upload_id,
      }).toEqual({
        changed: true,
        status: VideoStatus.PROCESSING,
        uploadId: null,
      });
    });

    it('should affect no rows when the current status differs from the expected one', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));
      await videosRepository.transitionStatus(
        created.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
      );

      const changed = await videosRepository.transitionStatus(
        created.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        { upload_id: null },
      );
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });

      expect({ changed, uploadId: persisted.upload_id }).toEqual({
        changed: false,
        uploadId: created.upload_id,
      });
    });
  });

  describe('markReady', () => {
    it('should store the processing result and clear the error message', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));
      await videoRepository.update(created.id, {
        status: VideoStatus.PROCESSING,
        error_message: 'previous attempt failed',
      });

      const changed = await videosRepository.markReady(created.id, {
        durationSeconds: 12.5,
        metadata: METADATA,
        thumbnailKey: VIDEO_STORAGE_KEYS.thumbnail(created.id),
      });
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });

      expect(changed).toBe(true);
      expect(persisted).toMatchObject({
        status: VideoStatus.READY,
        duration_seconds: 12.5,
        metadata: METADATA,
        thumbnail_key: `videos/${created.id}/thumbnail.jpg`,
        processed_at: expect.any(Date) as Date,
        error_message: null,
      });
    });

    it('should not touch a video that is not processing', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));

      const changed = await videosRepository.markReady(created.id, {
        durationSeconds: 1,
        metadata: METADATA,
        thumbnailKey: VIDEO_STORAGE_KEYS.thumbnail(created.id),
      });
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });

      expect({ changed, status: persisted.status }).toEqual({
        changed: false,
        status: VideoStatus.DRAFT,
      });
    });
  });

  describe('markError', () => {
    it('should store a truncated error message and clear the upload id', async () => {
      const channel = await createChannel();
      const created = await videosRepository.createDraft(draftData(channel.id));

      const changed = await videosRepository.markError(
        created.id,
        VideoStatus.DRAFT,
        'x'.repeat(600),
      );
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });

      expect({
        changed,
        status: persisted.status,
        messageLength: persisted.error_message?.length,
        uploadId: persisted.upload_id,
      }).toEqual({
        changed: true,
        status: VideoStatus.ERROR,
        messageLength: 500,
        uploadId: null,
      });
    });
  });
});
