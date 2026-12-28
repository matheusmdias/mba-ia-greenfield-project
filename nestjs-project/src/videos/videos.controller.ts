import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { MediaUrlDto } from './dto/media-url.dto';
import { UploadSessionDto } from './dto/upload-session.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideoSlugParamDto } from './dto/video-slug-param.dto';
import { VideosService } from './videos.service';

const ERROR_SCHEMA = { $ref: getSchemaPath(ApiErrorEnvelope) };

/**
 * Owner-only video routes (phase-03-videos/TD-11). The global throttler limit
 * is raised to 120 requests/minute per route and IP, so status polling and
 * upload resumes are not rejected (phase-03-videos/TD-14).
 */
@ApiTags('videos')
@ApiBearerAuth('access-token')
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Pre-register a video and start its upload',
    description:
      "Creates the video as a draft in the authenticated user's channel and opens a multipart upload. The file is sent straight to the storage through the presigned part URLs returned in `upload.parts`.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created with its upload session',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (VALIDATION_ERROR)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'The authenticated user has no channel (CHANNEL_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Get(':slug')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the video with its processing status, metadata and a presigned thumbnail URL once processed.',
  })
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid slug (VALIDATION_ERROR)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param() params: VideoSlugParamDto,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(user.sub, params.slug);
  }

  @Get(':slug/upload')
  @ApiOperation({
    summary: 'Resume an upload',
    description:
      'Lists the parts already received by the storage and issues new presigned URLs for the pending parts.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload session with the pending parts',
    type: UploadSessionDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid slug (VALIDATION_ERROR)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description:
      'The video is not a draft with an open multipart upload (INVALID_VIDEO_STATUS)',
    schema: ERROR_SCHEMA,
  })
  async getUploadSession(
    @CurrentUser() user: JwtPayload,
    @Param() params: VideoSlugParamDto,
  ): Promise<UploadSessionDto> {
    return this.videosService.getUploadSession(user.sub, params.slug);
  }

  @Post(':slug/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete an upload',
    description:
      'Closes the multipart upload, checks the stored object and queues the video for processing. Safe to retry: a previously closed upload resumes from the object check.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed; the video is now processing',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid body (VALIDATION_ERROR) or parts not matching the uploaded ones (INVALID_UPLOAD_PARTS)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not a draft (INVALID_VIDEO_STATUS)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 422,
    description:
      'The stored object size differs from size_bytes; the object is removed and the video fails (UPLOAD_SIZE_MISMATCH)',
    schema: ERROR_SCHEMA,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param() params: VideoSlugParamDto,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    return this.videosService.completeUpload(user.sub, params.slug, dto.parts);
  }

  @Get(':slug/stream')
  @ApiOperation({
    summary: 'Get the streaming URL',
    description:
      'Returns a presigned URL of the original file. The player sends Range requests straight to the storage, which answers 206 Partial Content.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned streaming URL',
    type: MediaUrlDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid slug (VALIDATION_ERROR)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready yet (INVALID_VIDEO_STATUS)',
    schema: ERROR_SCHEMA,
  })
  async getStreamUrl(
    @CurrentUser() user: JwtPayload,
    @Param() params: VideoSlugParamDto,
  ): Promise<MediaUrlDto> {
    return this.videosService.getStreamUrl(user.sub, params.slug);
  }

  @Get(':slug/download')
  @ApiOperation({
    summary: 'Get the download URL',
    description:
      'Returns a presigned URL that serves the original file as an attachment named after the uploaded file.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: MediaUrlDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid slug (VALIDATION_ERROR)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description:
      'Video not found or owned by another channel (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready yet (INVALID_VIDEO_STATUS)',
    schema: ERROR_SCHEMA,
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param() params: VideoSlugParamDto,
  ): Promise<MediaUrlDto> {
    return this.videosService.getDownloadUrl(user.sub, params.slug);
  }
}
