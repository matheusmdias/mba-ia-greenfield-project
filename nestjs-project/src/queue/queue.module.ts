import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import redisConfig from '../config/redis.config';

/**
 * Shared BullMQ connection to Redis (phase-03-videos/TD-01). Queues are
 * registered by the feature modules; consumers live only in the worker
 * process (phase-03-videos/TD-06).
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>) => ({
        connection: { host: config.host, port: config.port },
      }),
    }),
  ],
})
export class QueueModule {}
