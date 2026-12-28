import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import redisConfig from '../config/redis.config';
import { QueueModule } from './queue.module';

describe('QueueModule', () => {
  it('should provide queues connected with the redis configuration', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [redisConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: 'queue-module-spec' }),
      ],
    }).compile();

    const queue = module.get<Queue>(getQueueToken('queue-module-spec'));
    const connection = queue.opts.connection as { host: string; port: number };

    expect(connection).toMatchObject({
      host: process.env.REDIS_HOST ?? 'redis',
      port: Number(process.env.REDIS_PORT ?? 6379),
    });
    await module.close();
  }, 30000);
});
