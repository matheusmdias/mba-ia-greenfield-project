import { ApiProperty } from '@nestjs/swagger';
import type {
  PresignedPartView,
  UploadSessionView,
  UploadedPartView,
} from '../videos.types';

export class UploadedPartDto implements UploadedPartView {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: '"9b2cf535f27731c974343645a3985328"' })
  etag: string;

  @ApiProperty({ example: 67108864 })
  size: number;
}

export class PresignedPartDto implements PresignedPartView {
  @ApiProperty({ example: 2 })
  part_number: number;

  @ApiProperty({
    description:
      'Presigned PUT URL bound to the exact part size; keep the returned ETag header for the completion',
  })
  url: string;
}

export class UploadSessionDto implements UploadSessionView {
  @ApiProperty({
    example: 67108864,
    description: 'Size of every part except possibly the last one (64 MiB)',
  })
  part_size: number;

  @ApiProperty({ example: 8, description: 'ceil(size_bytes / part_size)' })
  part_count: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Expiration of the URLs issued in this response (1 hour)',
  })
  expires_at: Date;

  @ApiProperty({
    type: [UploadedPartDto],
    description: 'Parts already received by the storage',
  })
  uploaded_parts: UploadedPartDto[];

  @ApiProperty({
    type: [PresignedPartDto],
    description: 'Presigned URLs for the pending parts only',
  })
  parts: PresignedPartDto[];
}
