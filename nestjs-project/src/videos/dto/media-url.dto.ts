import { ApiProperty } from '@nestjs/swagger';
import type { MediaUrlView } from '../videos.types';

export class MediaUrlDto implements MediaUrlView {
  @ApiProperty({
    description:
      'Presigned GET URL of the stored file; the storage answers Range requests with 206 Partial Content',
  })
  url: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Expiration of the URL (6 hours)',
  })
  expires_at: Date;
}
