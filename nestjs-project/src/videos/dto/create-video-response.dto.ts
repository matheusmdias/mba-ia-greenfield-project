import { ApiProperty } from '@nestjs/swagger';
import type { CreatedVideoView } from '../videos.types';
import { UploadSessionDto } from './upload-session.dto';
import { VideoResponseDto } from './video-response.dto';

export class CreateVideoResponseDto
  extends VideoResponseDto
  implements CreatedVideoView
{
  @ApiProperty({ type: UploadSessionDto })
  upload: UploadSessionDto;
}
