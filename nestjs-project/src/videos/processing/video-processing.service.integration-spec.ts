import { randomUUID } from 'crypto';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import storageConfig from '../../config/storage.config';
import { StorageModule } from '../../storage/storage.module';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { generateSampleVideo } from '../../test/sample-video';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from '../entities/video.entity';
import { generateVideoSlug } from '../video-slug.util';
import { VIDEO_STORAGE_KEYS } from '../videos.constants';
import { VideosRepository } from '../videos.repository';
import { PermanentProcessingError } from './media-processing.errors';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const FIRST_ATTEMPT = { attemptsMade: 0, maxAttempts: 3 };

describe('VideoProcessingService (integration — Postgres + MinIO + ffmpeg)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let service: VideoProcessingService;
  let sampleVideo: Buffer;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [VideoProcessingService, VideosRepository, MediaProbeService],
    }).compile();

    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    service = module.get(VideoProcessingService);

    const workDir = await mkdtemp(join(tmpdir(), 'video-processing-'));
    try {
      const samplePath = join(workDir, 'sample.mp4');
      await generateSampleVideo(samplePath, { durationSeconds: 2 });
      sampleVideo = await readFile(samplePath);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 60_000);

  afterAll(async () => {
    await Promise.all(createdKeys.map((key) => storage.deleteObject(key)));
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function arrangeProcessingVideo(body: Buffer): Promise<Video> {
    const suffix = ++counter;
    const user = await dataSource.getRepository(User).save({
      email: `processing_${suffix}@example.com`,
      password: 'hashed',
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: `Channel ${suffix}`,
      nickname: `processing_${suffix}`,
      user_id: user.id,
    });
    const id = randomUUID();
    const videoKey = VIDEO_STORAGE_KEYS.original(id);
    createdKeys.push(videoKey, VIDEO_STORAGE_KEYS.thumbnail(id));
    await storage.putObject(videoKey, body, 'video/mp4');
    return videoRepository.save(
      videoRepository.create({
        id,
        slug: generateVideoSlug(),
        channel_id: channel.id,
        title: 'Sample',
        original_filename: 'sample.mp4',
        content_type: 'video/mp4',
        size_bytes: body.length,
        status: VideoStatus.PROCESSING,
        video_key: videoKey,
        upload_id: null,
      }),
    );
  }

  it('should move a valid video to ready with duration, metadata and a stored JPEG thumbnail', async () => {
    const video = await arrangeProcessingVideo(sampleVideo);

    await service.process(video.id, FIRST_ATTEMPT);
    const persisted = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnail = await storage.headObject(
      VIDEO_STORAGE_KEYS.thumbnail(video.id),
    );

    expect({
      status: persisted.status,
      durationInRange:
        persisted.duration_seconds !== null &&
        Math.abs(persisted.duration_seconds - 2) <= 0.1,
      width: persisted.metadata?.width,
      height: persisted.metadata?.height,
      thumbnailKey: persisted.thumbnail_key,
      thumbnailContentType: thumbnail?.contentType,
      processed: persisted.processed_at instanceof Date,
    }).toEqual({
      status: VideoStatus.READY,
      durationInRange: true,
      width: 320,
      height: 240,
      thumbnailKey: `videos/${video.id}/thumbnail.jpg`,
      thumbnailContentType: 'image/jpeg',
      processed: true,
    });
  });

  it('should move an invalid file to error with the reason and fail permanently', async () => {
    const video = await arrangeProcessingVideo(
      Buffer.from('definitely not a video'),
    );

    const result = service.process(video.id, FIRST_ATTEMPT);

    await expect(result).rejects.toBeInstanceOf(PermanentProcessingError);
    const persisted = await videoRepository.findOneByOrFail({ id: video.id });
    expect({
      status: persisted.status,
      message: persisted.error_message,
    }).toEqual({
      status: VideoStatus.ERROR,
      message: expect.stringContaining(
        'Invalid data found when processing input',
      ) as string,
    });
  });
});
