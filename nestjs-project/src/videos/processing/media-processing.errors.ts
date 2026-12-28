/**
 * Permanent failure: the input is not a decodable media file or has no video
 * stream. Retrying cannot succeed (phase-03-videos/TD-08).
 */
export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}

/**
 * Transient failure: the tool could not run, timed out or could not read the
 * input (network, storage). Worth retrying (phase-03-videos/TD-08).
 */
export class MediaToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaToolError';
  }
}

/**
 * Raised by the processing service after recording a permanent failure; the
 * consumer turns it into BullMQ's `UnrecoverableError`, so the job is not
 * retried (phase-03-videos/TD-08).
 */
export class PermanentProcessingError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentProcessingError';
  }
}
