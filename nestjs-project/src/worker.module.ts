import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import databaseConfig from './config/database.config';
import {
  envValidationOptions,
  envValidationSchema,
} from './config/env.validation';
import redisConfig from './config/redis.config';
import storageConfig from './config/storage.config';
import { typeOrmOptionsFactory } from './database/typeorm-options';
import { QueueModule } from './queue/queue.module';
import { UsersModule } from './users/users.module';
import { VideoProcessingModule } from './videos/processing/video-processing.module';

/**
 * Root module of the `video-worker` process: queue consumer, storage, TypeORM
 * and media tools only — no HTTP layer (phase-03-videos/TD-06).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, storageConfig, redisConfig],
      validationSchema: envValidationSchema,
      validationOptions: envValidationOptions,
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: typeOrmOptionsFactory,
    }),
    QueueModule,
    // Registers User/Channel, required by the metadata of the Video → Channel relation.
    UsersModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
