import { sql } from "drizzle-orm";

// JS Date loses PostgreSQL microseconds. Date-only log filters still mean midnight UTC,
// independent of the database connection's time zone.
export function timestampParam(value: string) {
  const timestamp = value.length === 10 ? value + "T00:00:00Z" : value;
  return sql`${timestamp}::timestamptz`;
}
