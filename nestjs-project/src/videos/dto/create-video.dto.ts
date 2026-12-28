import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_VIDEO_SIZE_BYTES } from '../videos.constants';
import type { CreateVideoInput } from '../videos.types';

export class CreateVideoDto implements CreateVideoInput {
  /** Video title. Defaults to the file name without its extension. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title?: string;

  /** Original file name, reused in the download `Content-Disposition`. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /** File size in bytes, up to 10 GiB (10737418240). */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size_bytes: number;

  /** MIME type of the file. Only `video/*` is accepted. */
  @IsString()
  @MaxLength(100)
  @Matches(/^video\/[A-Za-z0-9.+-]+$/, {
    message: 'content_type must be a video MIME type (video/*)',
  })
  content_type: string;
}
