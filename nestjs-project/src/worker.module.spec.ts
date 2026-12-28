import { ModulesContainer } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from './app.module';
import { VideoProcessingProcessor } from './videos/processing/video-processing.processor';
import { WorkerModule } from './worker.module';

function registeredControllers(module: TestingModule): string[] {
  const names: string[] = [];
  for (const nestModule of module.get(ModulesContainer).values()) {
    for (const wrapper of nestModule.controllers.values()) {
      names.push(wrapper.metatype?.name ?? 'anonymous');
    }
  }
  return names;
}

// compile() resolves the providers without running onModuleInit, so no BullMQ
// Worker is started and no real job is consumed by these tests.
describe('WorkerModule', () => {
  it('should register the video-processing consumer and no HTTP controllers', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect({
      consumer: module.get(VideoProcessingProcessor, { strict: false }),
      controllers: registeredControllers(module),
    }).toEqual({
      consumer: expect.any(
        VideoProcessingProcessor,
      ) as VideoProcessingProcessor,
      controllers: [],
    });
    await module.close();
  }, 30000);

  it('should keep the consumer out of the API (AppModule)', async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    expect(() =>
      module.get(VideoProcessingProcessor, { strict: false }),
    ).toThrow();
    await module.close();
  }, 30000);
});
