import { QueryFailedError } from 'typeorm';

export const PG_UNIQUE_VIOLATION = '23505';

type PgQueryFailedError = QueryFailedError & {
  code?: string;
  detail?: string;
};

/**
 * True when `error` is a Postgres unique violation on `column`
 * (detail `Key (<column>)=(<value>) already exists.`).
 */
export function isUniqueViolationOnColumn(
  error: unknown,
  column: string,
): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error as PgQueryFailedError;
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(`(${column})`)
  );
}
