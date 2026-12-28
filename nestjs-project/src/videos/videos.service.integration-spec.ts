import { randomUUID } from 'crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import redisConfig from '../config/redis.config';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './videos.constants';
import {
  InvalidUploadPartsException,
  InvalidVideoStatusException,
} from './videos.exceptions';
import { VideosRepository } from './videos.repository';
import { VideosService } from './videos.service';
import type { CreatedVideoView } from './videos.types';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const PART = 64 * 1024 * 1024;

// Isolates the jobs of this suite from the video-worker consuming the default prefix.
const QUEUE_TEST_PREFIX = `test-videos-service-${randomUUID()}`;

async function putPart(url: string, body: Buffer): Promise<Response> {
  return fetch(url, { method: 'PUT', body: new Uint8Array(body) });
}

describe('VideosService (integration — Postgres + MinIO + Redis)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let createdVideos: CreatedVideoView[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, redisConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        BullModule.forRootAsync({
          inject: [redisConfig.KEY],
          useFactory: (config: ConfigType<typeof redisConfig>) => ({
            connection: { host: config.host, port: config.port },
            prefix: QUEUE_TEST_PREFIX,
          }),
        }),
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideosService, VideosRepository],
    }).compile();

    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    service = module.get(VideosService);
    storage = module.get(StorageService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (createdVideos.length === 0) return;
    const videos = await videoRepository.findBy(
      createdVideos.map((video) => ({ id: video.id })),
    );
    await Promise.all(
      videos.map(async (video) => {
        if (video.upload_id !== null) {
          await storage.abortMultipartUpload(video.video_key, video.upload_id);
        }
        await storage.deleteObject(video.video_key);
      }),
    );
    createdVideos = [];
  });

  let counter = 0;
  async function createUserWithChannel(): Promise<User> {
    const suffix = ++counter;
    const user = await dataSource.getRepository(User).save({
      email: `videos_svc_${suffix}@example.com`,
      password: 'hashed',
    });
    await dataSource.getRepository(Channel).save({
      name: `Channel ${suffix}`,
      nickname: `videos_svc_${suffix}`,
      user_id: user.id,
    });
    return user;
  }

  async function createDraft(
    userId: string,
    sizeBytes: number,
  ): Promise<CreatedVideoView> {
    const created = await service.createDraft(userId, {
      filename: 'sample.mp4',
      size_bytes: sizeBytes,
      content_type: 'video/mp4',
    });
    createdVideos.push(created);
    return created;
  }

  /** Uploads the only part of a small draft through its presigned URL. */
  async function uploadSinglePart(created: CreatedVideoView): Promise<string> {
    const response = await putPart(
      created.upload.parts[0].url,
      Buffer.alloc(created.size_bytes, 5),
    );
    return response.headers.get('etag') ?? '';
  }

  describe('createDraft', () => {
    it('should persist a draft with the multipart upload id returned by the storage', async () => {
      const user = await createUserWithChannel();

      const created = await createDraft(user.id, 1024);
      const persisted = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: created.id });

      expect(persisted).toMatchObject({
        status: VideoStatus.DRAFT,
        slug: expect.stringMatching(/^[A-Za-z0-9_-]{11}$/) as string,
        video_key: `videos/${created.id}/original`,
        upload_id: expect.any(String) as string,
        title: 'sample',
      });
    });

    it('should return part URLs that accept a PUT of the exact part size', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, 1024);

      const response = await putPart(
        created.upload.parts[0].url,
        Buffer.alloc(1024, 7),
      );

      expect({
        status: response.status,
        etag: response.headers.get('etag'),
      }).toEqual({ status: 200, etag: expect.any(String) as string });
    });
  });

  describe('getUploadSession', () => {
    it('should list the uploaded part and sign only the pending one', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, PART + 1024);
      const lastPart = created.upload.parts[1];
      const uploadResponse = await putPart(lastPart.url, Buffer.alloc(1024, 3));

      const session = await service.getUploadSession(user.id, created.slug);

      expect({
        uploaded: session.uploaded_parts,
        pending: session.parts.map((part) => part.part_number),
      }).toEqual({
        uploaded: [
          {
            part_number: 2,
            etag: uploadResponse.headers.get('etag'),
            size: 1024,
          },
        ],
        pending: [1],
      });
    });
  });

  describe('completeUpload', () => {
    it('should leave the video processing and enqueue process-video with the video id as job id', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, 1024);
      const etag = await uploadSinglePart(created);

      const view = await service.completeUpload(user.id, created.slug, [
        { part_number: 1, etag },
      ]);
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });
      const job = await queue.getJob(created.id);

      expect({
        view: view.status,
        status: persisted.status,
        uploadId: persisted.upload_id,
        job: { name: job?.name, data: job?.data as unknown },
      }).toEqual({
        view: VideoStatus.PROCESSING,
        status: VideoStatus.PROCESSING,
        uploadId: null,
        job: { name: 'process-video', data: { videoId: created.id } },
      });
    });

    it('should reject a second completion of the same video', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, 1024);
      const parts = [{ part_number: 1, etag: await uploadSinglePart(created) }];
      await service.completeUpload(user.id, created.slug, parts);

      await expect(
        service.completeUpload(user.id, created.slug, parts),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
    });

    it('should keep the draft when an ETag does not match the uploaded part', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, 1024);
      await uploadSinglePart(created);

      const result = service.completeUpload(user.id, created.slug, [
        { part_number: 1, etag: '"00000000000000000000000000000000"' },
      ]);

      await expect(result).rejects.toBeInstanceOf(InvalidUploadPartsException);
      const persisted = await videoRepository.findOneByOrFail({
        id: created.id,
      });
      expect(persisted.status).toBe(VideoStatus.DRAFT);
    });

    it('should return to draft when the broker refuses the job and complete on a retry', async () => {
      const user = await createUserWithChannel();
      const created = await createDraft(user.id, 1024);
      const parts = [{ part_number: 1, etag: await uploadSinglePart(created) }];
      jest
        .spyOn(queue, 'add')
        .mockRejectedValueOnce(new Error('broker unavailable'));

      await expect(
        service.completeUpload(user.id, created.slug, parts),
      ).rejects.toThrow('broker unavailable');
      const afterFailure = await videoRepository.findOneByOrFail({
        id: created.id,
      });
      const retried = await service.completeUpload(
        user.id,
        created.slug,
        parts,
      );

      expect({
        afterFailure: afterFailure.status,
        retried: retried.status,
      }).toEqual({
        afterFailure: VideoStatus.DRAFT,
        retried: VideoStatus.PROCESSING,
      });
    });
  });

  describe('stream and download', () => {
    async function arrangeReadyVideo(
      userId: string,
      sizeBytes: number,
    ): Promise<CreatedVideoView> {
      const created = await createDraft(userId, sizeBytes);
      const etag = await uploadSinglePart(created);
      await service.completeUpload(userId, created.slug, [
        { part_number: 1, etag },
      ]);
      // Stands in for the worker, which owns the processing → ready transition.
      await videoRepository.update(created.id, { status: VideoStatus.READY });
      return created;
    }

    it('should return a stream URL that answers 206 to a Range request', async () => {
      const user = await createUserWithChannel();
      const created = await arrangeReadyVideo(user.id, 4096);

      const media = await service.getStreamUrl(user.id, created.slug);
      const response = await fetch(media.url, {
        headers: { Range: 'bytes=0-1023' },
      });
      const body = await response.arrayBuffer();

      expect({
        status: response.status,
        contentRange: response.headers.get('content-range'),
        length: body.byteLength,
      }).toEqual({
        status: 206,
        contentRange: 'bytes 0-1023/4096',
        length: 1024,
      });
    });

    it('should return a download URL served as an attachment with the original filename', async () => {
      const user = await createUserWithChannel();
      const created = await arrangeReadyVideo(user.id, 2048);

      const media = await service.getDownloadUrl(user.id, created.slug);
      const response = await fetch(media.url);
      await response.arrayBuffer();

      expect({
        status: response.status,
        disposition: response.headers.get('content-disposition'),
      }).toEqual({
        status: 200,
        disposition: expect.stringContaining(
          'attachment; filename="sample.mp4"',
        ) as string,
      });
    });
  });
});
