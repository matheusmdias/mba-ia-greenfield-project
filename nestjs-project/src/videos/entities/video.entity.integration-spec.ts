import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoMetadata, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const TEN_GIB = 10737418240;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const suffix = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_user_${suffix}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Channel ${suffix}`,
        nickname: `video_chan_${suffix}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channelId: string, overrides: Partial<Video> = {}) {
    const id = randomUUID();
    return videoRepository.create({
      id,
      slug: `slug${String(++counter).padStart(7, '0')}`,
      channel_id: channelId,
      title: 'My video',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      video_key: `videos/${id}/original`,
      upload_id: 'upload-id',
      ...overrides,
    });
  }

  it('should create a new video with status draft by default', async () => {
    const channel = await createChannel();

    const saved = await videoRepository.save(buildVideo(channel.id));
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
  });

  it('should enforce the unique slug constraint', async () => {
    const channel = await createChannel();
    await videoRepository.save(buildVideo(channel.id, { slug: 'AAAAAAAAAAA' }));

    await expect(
      videoRepository.save(buildVideo(channel.id, { slug: 'AAAAAAAAAAA' })),
    ).rejects.toThrow(/duplicate key/);
  });

  it('should reject a status outside the enum', async () => {
    const channel = await createChannel();
    const video = await videoRepository.save(buildVideo(channel.id));

    await expect(
      dataSource.query(`UPDATE "videos" SET "status" = $1 WHERE "id" = $2`, [
        'published',
        video.id,
      ]),
    ).rejects.toThrow(/invalid input value for enum/);
  });

  it('should reject a channel_id that does not reference a channel', async () => {
    await expect(
      videoRepository.save(buildVideo(randomUUID())),
    ).rejects.toThrow(/foreign key constraint/);
  });

  it('should read a size_bytes above 2^31 back as the same number', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(
      buildVideo(channel.id, { size_bytes: TEN_GIB }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.size_bytes).toBe(TEN_GIB);
  });

  it('should persist metadata as jsonb', async () => {
    const channel = await createChannel();
    const metadata: VideoMetadata = {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      bit_rate: 512000,
      video_codec: 'h264',
      width: 1920,
      height: 1080,
      frame_rate: 29.97,
      audio_codec: 'aac',
      audio_sample_rate: 48000,
      audio_channels: 2,
    };
    const saved = await videoRepository.save(
      buildVideo(channel.id, { metadata }),
    );

    const [row] = await dataSource.query<{ width: number }[]>(
      `SELECT ("metadata"->>'width')::int AS width FROM "videos" WHERE "id" = $1`,
      [saved.id],
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect({ width: row.width, metadata: found.metadata }).toEqual({
      width: 1920,
      metadata,
    });
  });

  it('should load the owning channel via the ManyToOne relation', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(buildVideo(channel.id));

    const found = await videoRepository.findOneOrFail({
      where: { id: saved.id },
      relations: ['channel'],
    });

    expect(found.channel.nickname).toBe(channel.nickname);
  });
});
