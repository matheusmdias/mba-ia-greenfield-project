import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { VIDEO_SLUG_PATTERN } from '../video-slug.util';

export class VideoSlugParamDto {
  // Explicit: a formatted identifier the plugin cannot describe, and the only
  // way the `{slug}` path parameter reaches the exported openapi.json.
  @ApiProperty({
    description: 'Public 11-character identifier of the video',
    example: 'Ab3_dE-fGh1',
    pattern: VIDEO_SLUG_PATTERN.source,
  })
  @Matches(VIDEO_SLUG_PATTERN, {
    message: 'slug must be a valid video identifier',
  })
  slug: string;
}
