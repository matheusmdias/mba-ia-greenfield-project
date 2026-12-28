import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageModule } from '../../storage/storage.module';
import { Video } from '../entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos.constants';
import { VideosRepository } from '../videos.repository';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/**
 * Processing side of videos, imported only by the WorkerModule. It registers
 * the repository itself instead of importing VideosModule, so the worker does
 * not load the HTTP controller or the producer service
 * (phase-03-videos/TD-06).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    StorageModule,
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  providers: [
    VideoProcessingService,
    VideosRepository,
    MediaProbeService,
    VideoProcessingProcessor,
  ],
})
export class VideoProcessingModule {}
