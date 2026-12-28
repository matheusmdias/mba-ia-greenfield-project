import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus, type VideoMetadata } from '../entities/video.entity';
import type { VideoView } from '../videos.types';

export class VideoMetadataDto implements VideoMetadata {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
  })
  format_name: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 1_200_000 })
  bit_rate: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 29.97 })
  frame_rate: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 48000 })
  audio_sample_rate: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 2 })
  audio_channels: number | null;
}

export class VideoResponseDto implements VideoView {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    description: 'Public identifier used in the video URLs',
    example: 'Ab3_dE-fGh1',
    pattern: '^[A-Za-z0-9_-]{11}$',
  })
  slug: string;

  @ApiProperty({ example: 'Holiday trip' })
  title: string;

  @ApiProperty({
    enum: VideoStatus,
    enumName: 'VideoStatus',
    description:
      'Upload/processing lifecycle: draft → processing → ready | error',
  })
  status: VideoStatus;

  @ApiProperty({ example: 'holiday-trip.mp4' })
  original_filename: string;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ example: 524288000 })
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 128.4 })
  duration_seconds: number | null;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Presigned thumbnail URL (valid for 6 hours) once processed',
  })
  thumbnail_url: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Reason of the definitive failure when status is error',
  })
  error_message: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: Date;
}
