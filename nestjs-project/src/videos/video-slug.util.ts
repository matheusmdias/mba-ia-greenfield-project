import { randomBytes } from 'crypto';

/** 8 random bytes (64 bits) encode to exactly 11 base64url characters (phase-03-videos/TD-09). */
const VIDEO_SLUG_RANDOM_BYTES = 8;

export const VIDEO_SLUG_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function generateVideoSlug(): string {
  return randomBytes(VIDEO_SLUG_RANDOM_BYTES).toString('base64url');
}
