import { randomUUID } from 'node:crypto';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const FIVE_MIB = 5 * 1024 * 1024;

async function putPart(url: string, body: Buffer): Promise<string> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  if (res.status !== 200) {
    throw new Error(`part upload failed with ${res.status}`);
  }
  return res.headers.get('etag') ?? '';
}

describe('StorageService (integration — MinIO)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let config: ConfigType<typeof storageConfig>;
  const createdKeys: string[] = [];

  const newKey = (name: string): string => {
    const key = `test/storage-${randomUUID()}/${name}`;
    createdKeys.push(key);
    return key;
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = module.get(StorageService);
    config = module.get<ConfigType<typeof storageConfig>>(storageConfig.KEY);
  });

  afterAll(async () => {
    await Promise.all(createdKeys.map((key) => storage.deleteObject(key)));
    await module.close();
  });

  it('uploads parts through presigned URLs, lists them and completes the object', async () => {
    const key = newKey('video.mp4');
    const part1 = Buffer.alloc(FIVE_MIB, 1);
    const part2 = Buffer.alloc(1024, 2);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const etag1 = await putPart(
      await storage.presignUploadPart(key, uploadId, 1, part1.length, 300),
      part1,
    );
    const etag2 = await putPart(
      await storage.presignUploadPart(key, uploadId, 2, part2.length, 300),
      part2,
    );
    const listed = await storage.listUploadedParts(key, uploadId);
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etag2 },
      { partNumber: 1, etag: etag1 },
    ]);

    expect(listed.map((p) => [p.partNumber, p.size])).toEqual([
      [1, part1.length],
      [2, part2.length],
    ]);
    await expect(storage.headObject(key)).resolves.toEqual({
      size: part1.length + part2.length,
      contentType: 'video/mp4',
    });
  });

  it('rejects a part body whose size differs from the signed Content-Length', async () => {
    const key = newKey('size.mp4');
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.presignUploadPart(key, uploadId, 1, 1024, 300);

    const res = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(2048),
    });

    expect(res.status).toBeGreaterThanOrEqual(400);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('throws StorageInvalidPartsError when completing with a wrong ETag', async () => {
    const key = newKey('etag.mp4');
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const body = Buffer.alloc(512, 3);
    await putPart(
      await storage.presignUploadPart(key, uploadId, 1, body.length, 300),
      body,
    );

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]),
    ).rejects.toBeInstanceOf(StorageInvalidPartsError);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('throws StorageUploadNotFoundError for an unknown upload id', async () => {
    const key = newKey('missing.mp4');

    await expect(
      storage.completeMultipartUpload(key, 'unknown-upload-id', [
        { partNumber: 1, etag: '"abc"' },
      ]),
    ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
  });

  it('serves Range requests with 206 and download URLs with an attachment disposition', async () => {
    const key = newKey('range.mp4');
    const content = Buffer.alloc(4096, 7);
    await storage.putObject(key, content, 'video/mp4');

    const streamUrl = await storage.presignGetObject(key, {
      expiresIn: 300,
      audience: 'internal',
    });
    const ranged = await fetch(streamUrl, {
      headers: { Range: 'bytes=0-1023' },
    });
    const downloadUrl = await storage.presignGetObject(key, {
      expiresIn: 300,
      audience: 'internal',
      downloadFilename: 'my video.mp4',
    });
    const download = await fetch(downloadUrl);

    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe(
      `bytes 0-1023/${content.length}`,
    );
    expect((await ranged.arrayBuffer()).byteLength).toBe(1024);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain(
      'attachment; filename="my video.mp4"',
    );
  });

  it('returns null from headObject for a missing object and deletes objects', async () => {
    const key = newKey('delete.bin');
    await storage.putObject(key, Buffer.from('x'), 'application/octet-stream');

    await storage.deleteObject(key);

    await expect(storage.headObject(key)).resolves.toBeNull();
  });

  it('signs public URLs with STORAGE_PUBLIC_ENDPOINT and internal URLs with STORAGE_ENDPOINT', async () => {
    const publicStorage = new StorageService({
      ...config,
      publicEndpoint: 'http://videos.example.test:9000',
    });

    const publicUrl = await publicStorage.presignGetObject('a/b.mp4', {
      expiresIn: 60,
      audience: 'public',
    });
    const internalUrl = await publicStorage.presignGetObject('a/b.mp4', {
      expiresIn: 60,
      audience: 'internal',
    });

    expect(new URL(publicUrl).host).toBe('videos.example.test:9000');
    expect(new URL(internalUrl).host).toBe(new URL(config.endpoint).host);
    publicStorage.onModuleDestroy();
  });
});
