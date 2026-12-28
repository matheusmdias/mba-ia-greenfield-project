import { mkdtemp, rm, writeFile } from 'fs/promises';
import { createServer, type Server, type Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test } from '@nestjs/testing';
import { generateSampleVideo } from '../../test/sample-video';
import { InvalidMediaError, MediaToolError } from './media-processing.errors';
import { MediaProbeService } from './media-probe.service';

describe('MediaProbeService (integration — ffmpeg)', () => {
  let service: MediaProbeService;
  let workDir: string;
  let sampleVideo: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [MediaProbeService],
    }).compile();
    service = module.get(MediaProbeService);

    workDir = await mkdtemp(join(tmpdir(), 'media-probe-'));
    sampleVideo = join(workDir, 'sample.mp4');
    await generateSampleVideo(sampleVideo, {
      durationSeconds: 2,
      width: 320,
      height: 240,
      frameRate: 25,
    });
  }, 60_000);

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  describe('probe', () => {
    it('should extract the duration, dimensions, frame rate and audio of a real video', async () => {
      const result = await service.probe(sampleVideo);

      expect({
        hasVideoStream: result.hasVideoStream,
        durationInRange:
          result.durationSeconds !== null &&
          result.durationSeconds >= 1.9 &&
          result.durationSeconds <= 2.1,
        width: result.metadata.width,
        height: result.metadata.height,
        frameRate: result.metadata.frame_rate,
        audioCodec: result.metadata.audio_codec,
      }).toEqual({
        hasVideoStream: true,
        durationInRange: true,
        width: 320,
        height: 240,
        frameRate: 25,
        audioCodec: 'aac',
      });
    });

    it('should throw InvalidMediaError for a file that is not media', async () => {
      const notMedia = join(workDir, 'notes.txt');
      await writeFile(notMedia, 'this is not a video');

      await expect(service.probe(notMedia)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should kill the process and throw MediaToolError when it exceeds the timeout', async () => {
      const { server, url, sockets } = await startStalledHttpServer();
      try {
        await expect(service.probe(url, { timeoutMs: 500 })).rejects.toEqual(
          new MediaToolError('ffprobe timed out after 500 ms'),
        );
      } finally {
        sockets.forEach((socket) => socket.destroy());
        server.close();
      }
    });
  });

  describe('extractThumbnail', () => {
    it('should return a JPEG frame', async () => {
      const jpeg = await service.extractThumbnail(sampleVideo, 1);

      expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    });

    it('should scale wide videos down to 1280 px', async () => {
      const wideVideo = join(workDir, 'wide.mp4');
      await generateSampleVideo(wideVideo, {
        durationSeconds: 1,
        width: 1920,
        height: 1080,
        withAudio: false,
      });
      const thumbnailPath = join(workDir, 'wide.jpg');
      await writeFile(
        thumbnailPath,
        await service.extractThumbnail(wideVideo, 0),
      );

      const thumbnail = await service.probe(thumbnailPath);

      expect({
        width: thumbnail.metadata.width,
        height: thumbnail.metadata.height,
      }).toEqual({ width: 1280, height: 720 });
    }, 60_000);

    it('should throw InvalidMediaError for a file that is not media', async () => {
      const notMedia = join(workDir, 'notes-thumbnail.txt');
      await writeFile(notMedia, 'still not a video');

      await expect(
        service.extractThumbnail(notMedia, 0),
      ).rejects.toBeInstanceOf(InvalidMediaError);
    });
  });
});

/** Accepts connections and never answers, so an HTTP client hangs until killed. */
async function startStalledHttpServer(): Promise<{
  server: Server;
  url: string;
  sockets: Socket[];
}> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('stalled server has no TCP address');
  }
  return {
    server,
    url: `http://127.0.0.1:${address.port}/video.mp4`,
    sockets,
  };
}
