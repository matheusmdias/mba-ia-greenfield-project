import { DomainException } from '../common/exceptions/domain.exception';

export class ChannelNotFoundException extends DomainException {
  constructor() {
    super(
      'CHANNEL_NOT_FOUND',
      404,
      'The authenticated user does not have a channel',
    );
  }
}

/** Also raised for videos of other channels, so their existence is not revealed (phase-03-videos/TD-11). */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class InvalidVideoStatusException extends DomainException {
  constructor(message: string) {
    super('INVALID_VIDEO_STATUS', 409, message);
  }
}

export class InvalidUploadPartsException extends DomainException {
  constructor(message: string) {
    super('INVALID_UPLOAD_PARTS', 400, message);
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor(declaredBytes: number, storedBytes: number) {
    super(
      'UPLOAD_SIZE_MISMATCH',
      422,
      `The uploaded object has ${storedBytes} bytes but ${declaredBytes} bytes were declared`,
    );
  }
}
