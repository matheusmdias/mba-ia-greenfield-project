import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from '../videos.constants';
import type { ProcessVideoJobData } from '../videos.types';
import { PermanentProcessingError } from './media-processing.errors';
import { VideoProcessingService } from './video-processing.service';

/**
 * Consumer of `process-video`, registered only by the worker process
 * (phase-03-videos/TD-06). One job at a time per worker; scale by replicas.
 */
@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: 1 })
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    try {
      await this.videoProcessingService.process(job.data.videoId, {
        attemptsMade: job.attemptsMade,
        maxAttempts: job.opts.attempts ?? 1,
      });
    } catch (error) {
      if (error instanceof PermanentProcessingError) {
        // Moves the job straight to the failed set, ignoring `attempts`.
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  @OnWorkerEvent('ready')
  onReady(): void {
    this.logger.log(`Consuming queue "${VIDEO_PROCESSING_QUEUE}"`);
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<ProcessVideoJobData>): void {
    this.logger.log(`Job ${job.id} completed (video ${job.data.videoId})`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<ProcessVideoJobData> | undefined, error: Error): void {
    this.logger.error(
      `Job ${job?.id} failed on attempt ${job?.attemptsMade} (video ${job?.data.videoId}): ${error.message}`,
    );
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Queue worker error: ${error.message}`, error.stack);
  }

  @OnWorkerEvent('closed')
  onClosed(): void {
    this.logger.log(`Stopped consuming queue "${VIDEO_PROCESSING_QUEUE}"`);
  }
}
