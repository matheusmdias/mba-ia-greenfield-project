import { VIDEO_SLUG_PATTERN, generateVideoSlug } from './video-slug.util';

describe('generateVideoSlug', () => {
  it('should return 11 characters from the base64url alphabet', () => {
    const slug = generateVideoSlug();

    expect(slug).toMatch(VIDEO_SLUG_PATTERN);
  });

  it('should return distinct values across calls', () => {
    const slugs = new Set(Array.from({ length: 1000 }, generateVideoSlug));

    expect(slugs.size).toBe(1000);
  });
});

describe('VIDEO_SLUG_PATTERN', () => {
  it.each(['abc', 'abcdefghijkl', 'abcdefghij!', 'abcdefghij='])(
    'should reject "%s"',
    (value) => {
      expect(VIDEO_SLUG_PATTERN.test(value)).toBe(false);
    },
  );
});
