import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { CompletedPartInput } from '../videos.types';

/** S3 multipart limit: part numbers go from 1 to 10000. */
const MAX_PARTS = 10_000;

export class CompletedPartDto implements CompletedPartInput {
  /** Part number, as listed in the upload session. */
  @IsInt()
  @Min(1)
  @Max(MAX_PARTS)
  part_number: number;

  /** `ETag` header returned by the storage for the part `PUT`. */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its `ETag`. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PARTS)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
