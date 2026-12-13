import { vi } from "vitest";

// Drizzle uses the Promise overload. The callback overload of pg.Pool.query returns void.
interface ReadPool {
  query(statement: string | { text: string }, values?: unknown[]): Promise<{ rows: object[] }>;
}

/** Pause on the old value returned by PostgreSQL, independent of how Drizzle selects it. */
export function pauseDatabaseRead(pool: ReadPool, oldValue: string) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = false;
  const query = pool.query.bind(pool);
  const mock = vi.spyOn(pool, "query").mockImplementation(async (...args) => {
    const result = await query(...args);
    if (!paused && result.rows.some((row) => Object.values(row).includes(oldValue))) {
      paused = true;
      started.resolve();
      await resume.promise;
    }
    return result;
  });
  return {
    async waitForRead(request: Promise<unknown>) {
      await Promise.race([started.promise, request]);
      if (!paused) throw new Error("Request completed without reading the expected database value");
    },
    release() {
      resume.resolve();
      mock.mockRestore();
    },
  };
}
