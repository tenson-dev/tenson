import { and, gte, lt, lte, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

// JS Date loses PostgreSQL microseconds. Date-only log filters still mean midnight UTC,
// independent of the database connection's time zone.
export function timestampParam(value: string) {
  const timestamp = value.length === 10 ? value + "T00:00:00Z" : value;
  return sql`${timestamp}::timestamptz`;
}

interface TimestampRange {
  startAt?: string;
  endAt?: string;
  endBefore?: string;
}

// An inclusive instant and an exclusive next-day boundary can both constrain the same query.
export function timestampRange(
  column: AnyPgColumn<{ data: Date }>,
  { startAt, endAt, endBefore }: TimestampRange,
) {
  return and(
    startAt ? gte(column, timestampParam(startAt)) : undefined,
    endAt ? lte(column, timestampParam(endAt)) : undefined,
    endBefore ? lt(column, timestampParam(endBefore)) : undefined,
  );
}
