import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './videos.constants';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  InvalidVideoStatusException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from './videos.exceptions';
import { VideosRepository } from './videos.repository';
import { VideosService } from './videos.service';

const USER_ID = '7a0c3f4e-31a4-4b8e-9d55-6f0f6a1b2c3d';
const CHANNEL: Pick<Channel, 'id' | 'user_id'> = {
  id: '0d5b7c1a-4c2e-4f7e-8a9b-1c2d3e4f5a6b',
  user_id: USER_ID,
};
const PART = 64 * 1024 * 1024;

function makeVideo(overrides: Partial<Video> = {}): Video {
  const video = new Video();
  Object.assign(video, {
    id: 'b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d',
    slug: 'Ab3_dE-fGh1',
    channel_id: CHANNEL.id,
    title: 'Trip',
    original_filename: 'trip.mp4',
    content_type: 'video/mp4',
    size_bytes: 1024,
    status: VideoStatus.DRAFT,
    video_key: 'videos/b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d/original',
    upload_id: 'upload-1',
    thumbnail_key: null,
    duration_seconds: null,
    metadata: null,
    error_message: null,
    processed_at: null,
    created_at: new Date('2026-12-28T10:00:00Z'),
    updated_at: new Date('2026-12-28T10:00:00Z'),
    ...overrides,
  });
  return video;
}

describe('VideosService', () => {
  let service: VideosService;
  const repository = {
    createDraft: jest.fn(),
    findOwnedBySlug: jest.fn(),
    findById: jest.fn(),
    transitionStatus: jest.fn(),
    markError: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
    listUploadedParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    headObject: jest.fn(),
    deleteObject: jest.fn(),
    presignGetObject: jest.fn(),
  };
  const queue = { add: jest.fn() };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    storage.presignUploadPart.mockImplementation(
      (_key: string, _uploadId: string, partNumber: number) =>
        Promise.resolve(`https://storage.test/part-${partNumber}`),
    );
    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: VideosRepository, useValue: repository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('createDraft', () => {
    const input = {
      filename: 'My Trip.final.mp4',
      size_bytes: 2 * PART + 100,
      content_type: 'video/mp4',
    };

    it('should throw ChannelNotFoundException when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(service.createDraft(USER_ID, input)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
    });

    it('should not open a multipart upload when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await service.createDraft(USER_ID, input).catch(() => undefined);

      expect(storage.createMultipartUpload.mock.calls).toHaveLength(0);
    });

    it('should abort the multipart upload and propagate the error when the insert fails', async () => {
      const insertError = new Error('insert failed');
      channelsService.findByUserId.mockResolvedValue(CHANNEL);
      storage.createMultipartUpload.mockResolvedValue('upload-9');
      repository.createDraft.mockRejectedValue(insertError);

      const result = service.createDraft(USER_ID, input);

      await expect(result).rejects.toBe(insertError);
      expect(storage.abortMultipartUpload.mock.calls).toEqual([
        [
          expect.stringMatching(/^videos\/[0-9a-f-]{36}\/original$/),
          'upload-9',
        ],
      ]);
    });

    it('should still propagate the insert error when the abort also fails', async () => {
      const insertError = new Error('insert failed');
      channelsService.findByUserId.mockResolvedValue(CHANNEL);
      storage.createMultipartUpload.mockResolvedValue('upload-9');
      repository.createDraft.mockRejectedValue(insertError);
      storage.abortMultipartUpload.mockRejectedValue(new Error('abort failed'));
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(service.createDraft(USER_ID, input)).rejects.toBe(
        insertError,
      );
    });

    it('should persist the draft under the storage key derived from its id', async () => {
      channelsService.findByUserId.mockResolvedValue(CHANNEL);
      storage.createMultipartUpload.mockResolvedValue('upload-9');
      repository.createDraft.mockImplementation((data: { id: string }) =>
        Promise.resolve(
          makeVideo({ id: data.id, size_bytes: input.size_bytes }),
        ),
      );

      await service.createDraft(USER_ID, input);

      const [[draft]] = repository.createDraft.mock.calls as [
        [{ id: string; videoKey: string; title: string; uploadId: string }],
      ];
      expect(draft).toMatchObject({
        videoKey: `videos/${draft.id}/original`,
        title: 'My Trip.final',
        uploadId: 'upload-9',
        channelId: CHANNEL.id,
      });
    });

    it('should return an upload session with one URL per part signed for its exact size', async () => {
      channelsService.findByUserId.mockResolvedValue(CHANNEL);
      storage.createMultipartUpload.mockResolvedValue('upload-9');
      repository.createDraft.mockResolvedValue(
        makeVideo({ size_bytes: input.size_bytes, upload_id: 'upload-9' }),
      );

      const created = await service.createDraft(USER_ID, input);

      expect({
        partCount: created.upload.part_count,
        partNumbers: created.upload.parts.map((p) => p.part_number),
        signedSizes: storage.presignUploadPart.mock.calls.map(
          (call: unknown[]) => call[3],
        ),
        uploaded: created.upload.uploaded_parts,
        thumbnail: created.thumbnail_url,
      }).toEqual({
        partCount: 3,
        partNumbers: [1, 2, 3],
        signedSizes: [PART, PART, 100],
        uploaded: [],
        thumbnail: null,
      });
    });

    it('should set expires_at one hour ahead', async () => {
      channelsService.findByUserId.mockResolvedValue(CHANNEL);
      storage.createMultipartUpload.mockResolvedValue('upload-9');
      repository.createDraft.mockResolvedValue(makeVideo());
      const before = Date.now();

      const created = await service.createDraft(USER_ID, input);

      const delta = created.upload.expires_at.getTime() - before;
      expect(delta).toBeGreaterThanOrEqual(3_600_000);
      expect(delta).toBeLessThan(3_610_000);
    });
  });

  describe('getUploadSession', () => {
    it('should throw VideoNotFoundException for a video the user does not own', async () => {
      repository.findOwnedBySlug.mockResolvedValue(null);

      await expect(
        service.getUploadSession(USER_ID, 'Ab3_dE-fGh1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should throw InvalidVideoStatusException when the video is not a draft', async () => {
      repository.findOwnedBySlug.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.getUploadSession(USER_ID, 'Ab3_dE-fGh1'),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
    });

    it('should throw InvalidVideoStatusException when the multipart upload is gone', async () => {
      repository.findOwnedBySlug.mockResolvedValue(makeVideo());
      storage.listUploadedParts.mockRejectedValue(
        new StorageUploadNotFoundError('videos/x/original'),
      );

      await expect(
        service.getUploadSession(USER_ID, 'Ab3_dE-fGh1'),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
    });

    it('should list the received parts and sign only the pending ones', async () => {
      repository.findOwnedBySlug.mockResolvedValue(
        makeVideo({ size_bytes: 2 * PART + 100 }),
      );
      storage.listUploadedParts.mockResolvedValue([
        { partNumber: 2, etag: '"etag-2"', size: PART },
      ]);

      const session = await service.getUploadSession(USER_ID, 'Ab3_dE-fGh1');

      expect({
        uploaded: session.uploaded_parts,
        pending: session.parts.map((p) => p.part_number),
      }).toEqual({
        uploaded: [{ part_number: 2, etag: '"etag-2"', size: PART }],
        pending: [1, 3],
      });
    });
  });

  describe('completeUpload', () => {
    const PARTS = [{ part_number: 1, etag: '"etag-1"' }];

    function arrangeDraft(overrides: Partial<Video> = {}): Video {
      const video = makeVideo(overrides);
      repository.findOwnedBySlug.mockResolvedValue(video);
      repository.findById.mockResolvedValue(
        makeVideo({
          ...overrides,
          status: VideoStatus.PROCESSING,
          upload_id: null,
        }),
      );
      repository.transitionStatus.mockResolvedValue(true);
      storage.headObject.mockResolvedValue({ size: video.size_bytes });
      queue.add.mockResolvedValue({ id: video.id });
      return video;
    }

    it('should throw InvalidVideoStatusException when the video is not a draft', async () => {
      arrangeDraft({ status: VideoStatus.PROCESSING, upload_id: null });

      await expect(
        service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
    });

    it('should throw InvalidUploadPartsException and keep the draft when the storage rejects the parts', async () => {
      arrangeDraft();
      storage.completeMultipartUpload.mockRejectedValue(
        new StorageInvalidPartsError('videos/x/original', 'InvalidPart'),
      );

      await expect(
        service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(repository.transitionStatus.mock.calls).toHaveLength(0);
    });

    it('should throw InvalidUploadPartsException when the object does not exist after completion', async () => {
      arrangeDraft();
      storage.headObject.mockResolvedValue(null);

      await expect(
        service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    });

    it('should remove the object, mark the video as error and throw UploadSizeMismatchException on a size mismatch', async () => {
      const video = arrangeDraft({ size_bytes: 2048 });
      storage.headObject.mockResolvedValue({ size: 1024 });

      const result = service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS);

      await expect(result).rejects.toBeInstanceOf(UploadSizeMismatchException);
      expect({
        deleted: storage.deleteObject.mock.calls,
        markedFrom: repository.markError.mock.calls.map((call: unknown[]) =>
          call.slice(0, 2),
        ),
        enqueued: queue.add.mock.calls.length,
      }).toEqual({
        deleted: [[video.video_key]],
        markedFrom: [[video.id, VideoStatus.DRAFT]],
        enqueued: 0,
      });
    });

    it('should return the video to draft with its upload id and propagate the error when enqueueing fails', async () => {
      const video = arrangeDraft();
      const brokerError = new Error('broker unavailable');
      queue.add.mockRejectedValue(brokerError);

      const result = service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS);

      await expect(result).rejects.toBe(brokerError);
      expect(repository.transitionStatus.mock.calls[1]).toEqual([
        video.id,
        VideoStatus.PROCESSING,
        VideoStatus.DRAFT,
        { upload_id: video.upload_id },
      ]);
    });

    it('should carry on when the multipart upload was already closed and the object exists', async () => {
      arrangeDraft();
      storage.completeMultipartUpload.mockRejectedValue(
        new StorageUploadNotFoundError('videos/x/original'),
      );

      const view = await service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS);

      expect(view.status).toBe(VideoStatus.PROCESSING);
    });

    it('should throw InvalidVideoStatusException when another request already started processing', async () => {
      arrangeDraft();
      repository.transitionStatus.mockResolvedValue(false);

      await expect(
        service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
      expect(queue.add.mock.calls).toHaveLength(0);
    });

    it('should move the draft to processing and enqueue process-video with the video id as job id', async () => {
      const video = arrangeDraft();

      await service.completeUpload(USER_ID, 'Ab3_dE-fGh1', PARTS);

      expect({
        transition: repository.transitionStatus.mock.calls[0] as unknown[],
        job: queue.add.mock.calls[0] as unknown[],
      }).toEqual({
        transition: [
          video.id,
          VideoStatus.DRAFT,
          VideoStatus.PROCESSING,
          { upload_id: null },
        ],
        job: [
          'process-video',
          { videoId: video.id },
          {
            jobId: video.id,
            attempts: 3,
            backoff: { type: 'exponential', delay: 10000 },
            removeOnComplete: { age: 86400 },
            removeOnFail: { age: 604800 },
          },
        ],
      });
    });
  });

  describe('reading', () => {
    it('should throw VideoNotFoundException when the user does not own the video', async () => {
      repository.findOwnedBySlug.mockResolvedValue(null);

      await expect(
        service.getVideo(USER_ID, 'Ab3_dE-fGh1'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should return a null thumbnail_url when the video has no thumbnail', async () => {
      repository.findOwnedBySlug.mockResolvedValue(makeVideo());

      const view = await service.getVideo(USER_ID, 'Ab3_dE-fGh1');

      expect({
        thumbnail: view.thumbnail_url,
        presigned: storage.presignGetObject.mock.calls.length,
      }).toEqual({ thumbnail: null, presigned: 0 });
    });

    it('should presign the thumbnail for six hours when the video has one', async () => {
      repository.findOwnedBySlug.mockResolvedValue(
        makeVideo({
          status: VideoStatus.READY,
          thumbnail_key: 'videos/x/thumbnail.jpg',
        }),
      );
      storage.presignGetObject.mockResolvedValue('https://storage.test/thumb');

      const view = await service.getVideo(USER_ID, 'Ab3_dE-fGh1');

      expect({
        thumbnail: view.thumbnail_url,
        call: storage.presignGetObject.mock.calls[0] as unknown[],
      }).toEqual({
        thumbnail: 'https://storage.test/thumb',
        call: [
          'videos/x/thumbnail.jpg',
          { audience: 'public', expiresIn: 21600 },
        ],
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
      'should refuse the stream URL of a %s video',
      async (status) => {
        repository.findOwnedBySlug.mockResolvedValue(makeVideo({ status }));

        await expect(
          service.getStreamUrl(USER_ID, 'Ab3_dE-fGh1'),
        ).rejects.toBeInstanceOf(InvalidVideoStatusException);
      },
    );

    it('should refuse the download URL of a video that is not ready', async () => {
      repository.findOwnedBySlug.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.getDownloadUrl(USER_ID, 'Ab3_dE-fGh1'),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
    });

    it('should return a public stream URL of the original file valid for six hours', async () => {
      const video = makeVideo({ status: VideoStatus.READY });
      repository.findOwnedBySlug.mockResolvedValue(video);
      storage.presignGetObject.mockResolvedValue('https://storage.test/v');
      const before = Date.now();

      const media = await service.getStreamUrl(USER_ID, 'Ab3_dE-fGh1');

      const ttl = media.expires_at.getTime() - before;
      expect({
        url: media.url,
        call: storage.presignGetObject.mock.calls[0] as unknown[],
        ttlInRange: ttl >= 21_600_000 && ttl < 21_610_000,
      }).toEqual({
        url: 'https://storage.test/v',
        call: [
          video.video_key,
          { audience: 'public', expiresIn: 21600, downloadFilename: undefined },
        ],
        ttlInRange: true,
      });
    });

    it('should sign the download URL with the original filename', async () => {
      const video = makeVideo({
        status: VideoStatus.READY,
        original_filename: 'férias 2026.mp4',
      });
      repository.findOwnedBySlug.mockResolvedValue(video);
      storage.presignGetObject.mockResolvedValue('https://storage.test/d');

      await service.getDownloadUrl(USER_ID, 'Ab3_dE-fGh1');

      expect(storage.presignGetObject.mock.calls[0] as unknown[]).toEqual([
        video.video_key,
        {
          audience: 'public',
          expiresIn: 21600,
          downloadFilename: 'férias 2026.mp4',
        },
      ]);
    });
  });
});
