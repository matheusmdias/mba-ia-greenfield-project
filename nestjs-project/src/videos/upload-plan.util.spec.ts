import { planUpload } from './upload-plan.util';

const MIB = 1024 * 1024;
const PART = 64 * MIB;

describe('planUpload', () => {
  it('should use a single part for a file smaller than the part size', () => {
    const plan = planUpload(1024);

    expect(plan).toEqual({
      partSize: PART,
      partCount: 1,
      parts: [{ partNumber: 1, sizeBytes: 1024 }],
    });
  });

  it('should use a single full part for a file of exactly the part size', () => {
    const plan = planUpload(PART);

    expect(plan.parts).toEqual([{ partNumber: 1, sizeBytes: PART }]);
  });

  it('should split 10 GiB into 160 parts of 64 MiB', () => {
    const plan = planUpload(10 * 1024 * MIB);

    expect({
      partCount: plan.partCount,
      sizes: new Set(plan.parts.map((part) => part.sizeBytes)),
      last: plan.parts[plan.parts.length - 1].partNumber,
    }).toEqual({ partCount: 160, sizes: new Set([PART]), last: 160 });
  });

  it('should make only the last part smaller', () => {
    const plan = planUpload(2 * PART + 10);

    expect(plan.parts).toEqual([
      { partNumber: 1, sizeBytes: PART },
      { partNumber: 2, sizeBytes: PART },
      { partNumber: 3, sizeBytes: 10 },
    ]);
  });

  it('should plan parts whose sizes add up to the declared size', () => {
    const sizeBytes = 5 * PART + 12345;

    const plan = planUpload(sizeBytes);

    expect(plan.parts.reduce((sum, part) => sum + part.sizeBytes, 0)).toBe(
      sizeBytes,
    );
  });
});
