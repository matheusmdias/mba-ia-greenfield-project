import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateSampleVideo } from '../src/test/sample-video';
import { createE2eApp, registerConfirmAndLogin } from './support/e2e-app';

interface VideoBody {
  id: string;
  slug: string;
  status: string;
  size_bytes: number;
  duration_seconds: number | null;
  metadata: { width: number | null; height: number | null } | null;
  thumbnail_url: string | null;
  error_message: string | null;
}

interface CreatedVideoBody extends VideoBody {
  upload: {
    part_size: number;
    parts: { part_number: number; url: string }[];
  };
}

interface MediaUrlBody {
  url: string;
  expires_at: string;
}

/** Processing is done by the `video-worker` container consuming the real queue. */
const PROCESSING_TIMEOUT_MS = 60_000;
/** 1 request/s keeps the polling well below the 120 requests/min limit. */
const POLL_INTERVAL_MS = 1_000;

const STORAGE_HOST = new URL(
  process.env.STORAGE_PUBLIC_ENDPOINT ?? 'http://minio:9000',
).host;

describe('Video upload, processing and playback flow (e2e)', () => {
  let app: INestApplication<App>;
  let token: string;
  let original: Buffer;
  let created: CreatedVideoBody;
  let processed: VideoBody;
  const apiContentTypes: string[] = [];

  beforeAll(async () => {
    app = await createE2eApp();
    const dataSource = app.get(DataSource);
    await cleanAllTables(dataSource);
    app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
    token = await registerConfirmAndLogin(app, 'flow@example.com');

    original = await generateRealVideo();
    created = await createDraft(original.length);
    const parts = await uploadParts(created, original);
    const completed = await api()
      .post(`/videos/${created.slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);
    apiContentTypes.push(completed.headers['content-type']);
    expect((completed.body as VideoBody).status).toBe('processing');

    processed = await waitUntilProcessed(created.slug);
  }, PROCESSING_TIMEOUT_MS + 60_000);

  afterAll(async () => {
    await app.close();
  });

  it('should reach ready with the extracted duration and metadata', () => {
    expect({
      status: processed.status,
      error: processed.error_message,
      durationNearTwoSeconds:
        processed.duration_seconds !== null &&
        Math.abs(processed.duration_seconds - 2) <= 0.1,
      width: processed.metadata?.width,
      height: processed.metadata?.height,
    }).toEqual({
      status: 'ready',
      error: null,
      durationNearTwoSeconds: true,
      width: 320,
      height: 240,
    });
  });

  it('should serve the generated thumbnail as a JPEG', async () => {
    const response = await fetch(processed.thumbnail_url ?? '');
    const body = Buffer.from(await response.arrayBuffer());

    expect({
      status: response.status,
      contentType: response.headers.get('content-type'),
      jpegMagic: body.subarray(0, 2).toString('hex'),
    }).toEqual({ status: 200, contentType: 'image/jpeg', jpegMagic: 'ffd8' });
  });

  it('should stream the original with 206 Partial Content for a Range request', async () => {
    const media = await getMediaUrl('stream');

    const response = await fetch(media.url, {
      headers: { Range: 'bytes=0-1023' },
    });
    const body = Buffer.from(await response.arrayBuffer());

    expect({
      status: response.status,
      contentRange: response.headers.get('content-range'),
      length: body.length,
      sameBytes: body.equals(original.subarray(0, 1024)),
    }).toEqual({
      status: 206,
      contentRange: `bytes 0-1023/${original.length}`,
      length: 1024,
      sameBytes: true,
    });
  });

  it('should download the original file as an attachment', async () => {
    const media = await getMediaUrl('download');

    const response = await fetch(media.url);
    const body = Buffer.from(await response.arrayBuffer());

    expect({
      status: response.status,
      disposition: response.headers.get('content-disposition'),
      sameBytes: body.equals(original),
    }).toEqual({
      status: 200,
      disposition: expect.stringContaining(
        'attachment; filename="flow-sample.mp4"',
      ) as string,
      sameBytes: true,
    });
  });

  it('should move the bytes only through storage URLs while the API answers JSON', async () => {
    const stream = await getMediaUrl('stream');
    const download = await getMediaUrl('download');
    const byteUrls = [
      ...created.upload.parts.map((part) => part.url),
      processed.thumbnail_url ?? '',
      stream.url,
      download.url,
    ];

    expect({
      hosts: [...new Set(byteUrls.map((url) => new URL(url).host))],
      apiContentTypes: [
        ...new Set(apiContentTypes.map((type) => type.split(';')[0])),
      ],
    }).toEqual({
      hosts: [STORAGE_HOST],
      apiContentTypes: ['application/json'],
    });
  });

  function api() {
    return request(app.getHttpServer());
  }

  async function createDraft(sizeBytes: number): Promise<CreatedVideoBody> {
    const res = await api()
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        filename: 'flow-sample.mp4',
        size_bytes: sizeBytes,
        content_type: 'video/mp4',
      })
      .expect(201);
    apiContentTypes.push(res.headers['content-type']);
    return res.body as CreatedVideoBody;
  }

  async function uploadParts(
    draft: CreatedVideoBody,
    file: Buffer,
  ): Promise<{ part_number: number; etag: string }[]> {
    const parts: { part_number: number; etag: string }[] = [];
    for (const part of draft.upload.parts) {
      const start = (part.part_number - 1) * draft.upload.part_size;
      const chunk = file.subarray(start, start + draft.upload.part_size);
      const response = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(chunk),
      });
      expect(response.status).toBe(200);
      parts.push({
        part_number: part.part_number,
        etag: response.headers.get('etag') ?? '',
      });
    }
    return parts;
  }

  async function waitUntilProcessed(slug: string): Promise<VideoBody> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      const res = await api()
        .get(`/videos/${slug}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      apiContentTypes.push(res.headers['content-type']);
      const video = res.body as VideoBody;
      if (video.status === 'ready' || video.status === 'error') return video;
      if (Date.now() > deadline) {
        throw new Error(
          `Video still "${video.status}" after ${PROCESSING_TIMEOUT_MS} ms — is the video-worker container running?`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  async function getMediaUrl(
    route: 'stream' | 'download',
  ): Promise<MediaUrlBody> {
    const res = await api()
      .get(`/videos/${created.slug}/${route}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    apiContentTypes.push(res.headers['content-type']);
    return res.body as MediaUrlBody;
  }
});

/** A real 2-second MP4 (320x240, 25 fps, AAC) generated with ffmpeg. */
async function generateRealVideo(): Promise<Buffer> {
  const workDir = await mkdtemp(join(tmpdir(), 'videos-flow-'));
  try {
    const path = join(workDir, 'flow-sample.mp4');
    await generateSampleVideo(path, { durationSeconds: 2 });
    return await readFile(path);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
