import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  STORAGE_ACCESS_KEY: 'storage-user',
  STORAGE_SECRET_KEY: 'storage-secret',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({}) as {
      value: Record<string, string>;
      error?: Error;
    };
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

type ValidatedEnv = Record<string, string | number | undefined>;

const validateWithout = (keys: string[], env: Record<string, string> = {}) => {
  const base: Record<string, string> = { ...requiredEnv, ...env };
  for (const key of keys) delete base[key];
  return envValidationSchema.validate(base, {
    allowUnknown: true,
    abortEarly: false,
  }) as { value: ValidatedEnv; error?: Error };
};

describe('envValidationSchema — storage and queue', () => {
  it('should reject a missing STORAGE_ACCESS_KEY', () => {
    const { error } = validateWithout(['STORAGE_ACCESS_KEY']);
    expect(error?.message).toContain('STORAGE_ACCESS_KEY');
  });

  it('should reject a missing STORAGE_SECRET_KEY', () => {
    const { error } = validateWithout(['STORAGE_SECRET_KEY']);
    expect(error?.message).toContain('STORAGE_SECRET_KEY');
  });

  it('should default storage and redis settings to the Compose services', () => {
    const { value, error } = validateWithout([]);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      STORAGE_ENDPOINT: 'http://minio:9000',
      STORAGE_PUBLIC_ENDPOINT: 'http://minio:9000',
      STORAGE_REGION: 'us-east-1',
      STORAGE_BUCKET: 'streamtube-videos',
      REDIS_HOST: 'redis',
      REDIS_PORT: 6379,
    });
  });

  it('should default STORAGE_PUBLIC_ENDPOINT to the configured STORAGE_ENDPOINT', () => {
    const { value } = validateWithout([], {
      STORAGE_ENDPOINT: 'http://storage.internal:9000',
    });
    expect(value.STORAGE_PUBLIC_ENDPOINT).toBe('http://storage.internal:9000');
  });

  it('should keep an explicit STORAGE_PUBLIC_ENDPOINT', () => {
    const { value } = validateWithout([], {
      STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
    });
    expect(value.STORAGE_PUBLIC_ENDPOINT).toBe('http://localhost:9000');
  });

  it('should reject a non-URI STORAGE_ENDPOINT', () => {
    const { error } = validateWithout([], { STORAGE_ENDPOINT: 'not a url' });
    expect(error?.message).toContain('STORAGE_ENDPOINT');
  });
});
