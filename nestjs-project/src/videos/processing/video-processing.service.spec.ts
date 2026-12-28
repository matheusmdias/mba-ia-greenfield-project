import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { StorageService } from '../../storage/storage.service';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideosRepository } from '../videos.repository';
import {
  InvalidMediaError,
  MediaToolError,
  PermanentProcessingError,
} from './media-processing.errors';
import type { ProbeResult } from './media-probe.parser';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingService } from './video-processing.service';

const VIDEO_ID = 'b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const FIRST_ATTEMPT = { attemptsMade: 0, maxAttempts: 3 };
const LAST_ATTEMPT = { attemptsMade: 2, maxAttempts: 3 };

const PROBE: ProbeResult = {
  durationSeconds: 20,
  hasVideoStream: true,
  metadata: {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    bit_rate: 900_000,
    video_codec: 'mpeg4',
    width: 320,
    height: 240,
    frame_rate: 25,
    audio_codec: 'aac',
    audio_sample_rate: 44100,
    audio_channels: 1,
  },
};

function makeVideo(status: VideoStatus): Video {
  const video = new Video();
  Object.assign(video, {
    id: VIDEO_ID,
    status,
    video_key: `videos/${VIDEO_ID}/original`,
  });
  return video;
}

describe('VideoProcessingService', () => {
  let service: VideoProcessingService;
  const repository = {
    findById: jest.fn(),
    markReady: jest.fn(),
    markError: jest.fn(),
  };
  const storage = { presignGetObject: jest.fn(), putObject: jest.fn() };
  const media = { probe: jest.fn(), extractThumbnail: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    storage.presignGetObject.mockResolvedValue('http://minio:9000/signed');
    media.probe.mockResolvedValue(PROBE);
    media.extractThumbnail.mockResolvedValue(Buffer.from([0xff, 0xd8]));
    repository.markReady.mockResolvedValue(true);
    repository.markError.mockResolvedValue(true);

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: VideosRepository, useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: MediaProbeService, useValue: media },
      ],
    }).compile();
    service = module.get(VideoProcessingService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['missing', null],
    ['ready', makeVideo(VideoStatus.READY)],
    ['draft', makeVideo(VideoStatus.DRAFT)],
  ])('should end without effect for a %s video', async (_label, video) => {
    repository.findById.mockResolvedValue(video);

    await service.process(VIDEO_ID, FIRST_ATTEMPT);

    expect({
      probed: media.probe.mock.calls.length,
      ready: repository.markReady.mock.calls.length,
      error: repository.markError.mock.calls.length,
    }).toEqual({ probed: 0, ready: 0, error: 0 });
  });

  it('should read the original through an internal presigned URL', async () => {
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));

    await service.process(VIDEO_ID, FIRST_ATTEMPT);

    expect({
      presign: storage.presignGetObject.mock.calls[0] as unknown[],
      probedUrl: (media.probe.mock.calls[0] as unknown[])[0],
    }).toEqual({
      presign: [
        `videos/${VIDEO_ID}/original`,
        { audience: 'internal', expiresIn: 3600 },
      ],
      probedUrl: 'http://minio:9000/signed',
    });
  });

  it('should store the thumbnail taken at 10% of the duration and mark the video ready', async () => {
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));

    await service.process(VIDEO_ID, FIRST_ATTEMPT);

    expect({
      thumbnailAt: (media.extractThumbnail.mock.calls[0] as unknown[])[1],
      stored: storage.putObject.mock.calls[0] as unknown[],
      ready: repository.markReady.mock.calls[0] as unknown[],
    }).toEqual({
      thumbnailAt: 2,
      stored: [
        `videos/${VIDEO_ID}/thumbnail.jpg`,
        Buffer.from([0xff, 0xd8]),
        'image/jpeg',
      ],
      ready: [
        VIDEO_ID,
        {
          durationSeconds: 20,
          metadata: PROBE.metadata,
          thumbnailKey: `videos/${VIDEO_ID}/thumbnail.jpg`,
        },
      ],
    });
  });

  it('should take the thumbnail at 0s when the duration is unknown', async () => {
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));
    media.probe.mockResolvedValue({ ...PROBE, durationSeconds: null });

    await service.process(VIDEO_ID, FIRST_ATTEMPT);

    expect((media.extractThumbnail.mock.calls[0] as unknown[])[1]).toBe(0);
  });

  it('should mark the video as error and throw PermanentProcessingError when there is no video stream', async () => {
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));
    media.probe.mockResolvedValue({ ...PROBE, hasVideoStream: false });

    const result = service.process(VIDEO_ID, FIRST_ATTEMPT);

    await expect(result).rejects.toBeInstanceOf(PermanentProcessingError);
    expect(repository.markError.mock.calls).toEqual([
      [VIDEO_ID, VideoStatus.PROCESSING, 'The file has no video stream'],
    ]);
  });

  it('should treat invalid media as permanent on the first attempt', async () => {
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));
    media.probe.mockRejectedValue(
      new InvalidMediaError(
        'ffprobe: Invalid data found when processing input',
      ),
    );

    const result = service.process(VIDEO_ID, FIRST_ATTEMPT);

    await expect(result).rejects.toBeInstanceOf(PermanentProcessingError);
    expect(repository.markError.mock.calls).toHaveLength(1);
  });

  it('should keep the video processing and rethrow a transient failure before the last attempt', async () => {
    const transient = new MediaToolError('ffprobe failed: Connection refused');
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));
    media.probe.mockRejectedValue(transient);

    const result = service.process(VIDEO_ID, FIRST_ATTEMPT);

    await expect(result).rejects.toBe(transient);
    expect(repository.markError.mock.calls).toHaveLength(0);
  });

  it('should mark the video as error when the last attempt fails transiently', async () => {
    const transient = new MediaToolError('ffprobe timed out after 60000 ms');
    repository.findById.mockResolvedValue(makeVideo(VideoStatus.PROCESSING));
    media.probe.mockRejectedValue(transient);

    const result = service.process(VIDEO_ID, LAST_ATTEMPT);

    await expect(result).rejects.toBe(transient);
    expect(repository.markError.mock.calls).toEqual([
      [VIDEO_ID, VideoStatus.PROCESSING, 'ffprobe timed out after 60000 ms'],
    ]);
  });
});
