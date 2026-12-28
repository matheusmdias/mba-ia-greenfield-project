import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import type { ProcessVideoJobData } from '../videos.types';
import {
  MediaToolError,
  PermanentProcessingError,
} from './media-processing.errors';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

function makeJob(attemptsMade: number): Job<ProcessVideoJobData> {
  return {
    id: 'video-1',
    data: { videoId: 'video-1' },
    attemptsMade,
    opts: { attempts: 3 },
  } as Job<ProcessVideoJobData>;
}

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  const processingService = { process: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: VideoProcessingService, useValue: processingService },
      ],
    }).compile();
    processor = module.get(VideoProcessingProcessor);
  });

  it('should delegate the video id and the attempt bookkeeping', async () => {
    processingService.process.mockResolvedValue(undefined);

    await processor.process(makeJob(1));

    expect(processingService.process.mock.calls).toEqual([
      ['video-1', { attemptsMade: 1, maxAttempts: 3 }],
    ]);
  });

  it('should turn a permanent failure into an UnrecoverableError', async () => {
    processingService.process.mockRejectedValue(
      new PermanentProcessingError('The file has no video stream'),
    );

    await expect(processor.process(makeJob(0))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('should rethrow a transient failure as is so the job is retried', async () => {
    const transient = new MediaToolError('ffprobe failed: Connection refused');
    processingService.process.mockRejectedValue(transient);

    await expect(processor.process(makeJob(0))).rejects.toBe(transient);
  });
});
