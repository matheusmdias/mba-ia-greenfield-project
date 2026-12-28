import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { createE2eApp, registerConfirmAndLogin } from './support/e2e-app';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface PresignedPart {
  part_number: number;
  url: string;
}

interface CreatedVideoBody {
  id: string;
  slug: string;
  title: string;
  status: string;
  size_bytes: number;
  thumbnail_url: string | null;
  upload: {
    part_size: number;
    part_count: number;
    expires_at: string;
    uploaded_parts: { part_number: number; etag: string; size: number }[];
    parts: PresignedPart[];
  };
}

const VIDEO_INPUT = {
  title: 'My first video',
  filename: 'first-video.mp4',
  size_bytes: 2048,
  content_type: 'video/mp4',
};

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin(app, 'owner@example.com');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function createVideo(
    token = ownerToken,
    input: Record<string, unknown> = VIDEO_INPUT,
  ): Promise<CreatedVideoBody> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(input)
      .expect(201);
    return res.body as CreatedVideoBody;
  }

  async function putPart(url: string, size: number): Promise<string> {
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(size).fill(9),
    });
    expect(response.status).toBe(200);
    return response.headers.get('etag') ?? '';
  }

  describe('authentication', () => {
    it.each([
      ['post', '/videos'],
      ['get', '/videos/Ab3_dE-fGh1'],
      ['get', '/videos/Ab3_dE-fGh1/upload'],
      ['post', '/videos/Ab3_dE-fGh1/upload/complete'],
      ['get', '/videos/Ab3_dE-fGh1/stream'],
      ['get', '/videos/Ab3_dE-fGh1/download'],
    ] as const)(
      'should return 401 for %s %s without a token',
      async (method, path) => {
        await request(app.getHttpServer())[method](path).expect(401);
      },
    );
  });

  describe('POST /videos', () => {
    it('should return 201 with the draft and one presigned URL per part', async () => {
      const created = await createVideo();

      expect({
        status: created.status,
        slugValid: /^[A-Za-z0-9_-]{11}$/.test(created.slug),
        title: created.title,
        thumbnail: created.thumbnail_url,
        partCount: created.upload.part_count,
        urls: created.upload.parts.length,
        uploaded: created.upload.uploaded_parts,
      }).toEqual({
        status: 'draft',
        slugValid: true,
        title: 'My first video',
        thumbnail: null,
        partCount: 1,
        urls: 1,
        uploaded: [],
      });
    });

    it.each([
      [
        { ...VIDEO_INPUT, size_bytes: 10737418241 },
        'size_bytes must not be greater than 10737418240',
      ],
      [
        { ...VIDEO_INPUT, content_type: 'image/png' },
        'content_type must be a video MIME type (video/*)',
      ],
      [{ ...VIDEO_INPUT, filename: '' }, 'filename should not be empty'],
    ])(
      'should return 400 VALIDATION_ERROR for an invalid body (%#)',
      async (input, expectedMessage) => {
        const res = await request(app.getHttpServer())
          .post('/videos')
          .set('Authorization', `Bearer ${ownerToken}`)
          .send(input)
          .expect(400);

        const body = res.body as ErrorBody;
        expect({ error: body.error, message: body.message }).toEqual({
          error: 'VALIDATION_ERROR',
          message: expect.arrayContaining([expectedMessage]) as string[],
        });
      },
    );

    it('should return 404 CHANNEL_NOT_FOUND when the user has no channel', async () => {
      await dataSource.query('DELETE FROM "channels"');

      const res = await request(app.getHttpServer())
        .post('/videos')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(VIDEO_INPUT)
        .expect(404);

      expect((res.body as ErrorBody).error).toBe('CHANNEL_NOT_FOUND');
    });
  });

  describe('GET /videos/:slug', () => {
    it('should return the video to its owner', async () => {
      const created = await createVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${created.slug}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(res.body).toMatchObject({ id: created.id, status: 'draft' });
    });

    it('should return 404 VIDEO_NOT_FOUND to another user', async () => {
      const created = await createVideo();
      const otherToken = await registerConfirmAndLogin(
        app,
        'other@example.com',
      );

      const res = await request(app.getHttpServer())
        .get(`/videos/${created.slug}`)
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(404);

      expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
    });

    it('should return 400 VALIDATION_ERROR for a malformed slug', async () => {
      const res = await request(app.getHttpServer())
        .get('/videos/not-a-slug')
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(400);

      expect((res.body as ErrorBody).message).toEqual([
        'slug must be a valid video identifier',
      ]);
    });

    it('should not throttle 20 consecutive status polls', async () => {
      const created = await createVideo();

      const statuses: number[] = [];
      for (let i = 0; i < 20; i++) {
        const res = await request(app.getHttpServer())
          .get(`/videos/${created.slug}`)
          .set('Authorization', `Bearer ${ownerToken}`);
        statuses.push(res.status);
      }

      expect(statuses.filter((status) => status === 429)).toHaveLength(0);
    });

    it('should throttle requests above 120 per minute', async () => {
      const created = await createVideo();

      let lastStatus = 0;
      for (let i = 0; i < 121; i++) {
        const res = await request(app.getHttpServer())
          .get(`/videos/${created.slug}`)
          .set('Authorization', `Bearer ${ownerToken}`);
        lastStatus = res.status;
      }

      expect(lastStatus).toBe(429);
    });
  });

  describe('upload routes', () => {
    it('should list the uploaded parts when resuming', async () => {
      const created = await createVideo();
      const etag = await putPart(created.upload.parts[0].url, 2048);

      const res = await request(app.getHttpServer())
        .get(`/videos/${created.slug}/upload`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);

      expect(res.body).toMatchObject({
        part_count: 1,
        uploaded_parts: [{ part_number: 1, etag, size: 2048 }],
        parts: [],
      });
    });

    it('should return 202 with the video processing after completing the upload', async () => {
      const created = await createVideo();
      const etag = await putPart(created.upload.parts[0].url, 2048);

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.slug}/upload/complete`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ parts: [{ part_number: 1, etag }] })
        .expect(202);

      expect(res.body).toMatchObject({ id: created.id, status: 'processing' });
    });

    it('should return 400 INVALID_UPLOAD_PARTS for an ETag that does not match', async () => {
      const created = await createVideo();
      await putPart(created.upload.parts[0].url, 2048);

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.slug}/upload/complete`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          parts: [
            { part_number: 1, etag: '"ffffffffffffffffffffffffffffffff"' },
          ],
        })
        .expect(400);

      expect((res.body as ErrorBody).error).toBe('INVALID_UPLOAD_PARTS');
    });

    it('should return 400 VALIDATION_ERROR for an empty part list', async () => {
      const created = await createVideo();

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.slug}/upload/complete`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ parts: [] })
        .expect(400);

      expect((res.body as ErrorBody).message).toEqual([
        'parts must contain at least 1 elements',
      ]);
    });
  });

  describe('media routes', () => {
    it.each(['stream', 'download'])(
      'should return 409 INVALID_VIDEO_STATUS for the %s URL of a draft',
      async (route) => {
        const created = await createVideo();

        const res = await request(app.getHttpServer())
          .get(`/videos/${created.slug}/${route}`)
          .set('Authorization', `Bearer ${ownerToken}`)
          .expect(409);

        expect((res.body as ErrorBody).error).toBe('INVALID_VIDEO_STATUS');
      },
    );
  });
});
