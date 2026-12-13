import type { DbPool } from "@workspace/db";
import { vi } from "vitest";

/** Hold a real PostgreSQL result until a concurrent writer has committed and invalidated Redis. */
export function pauseDatabaseRead(
  pool: DbPool,
  matches: (sql: string, parameters: unknown) => boolean,
) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = false;
  const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  const mock = vi.spyOn(pool, "query").mockImplementation((...args: unknown[]) => {
    const [command, parameters] = args;
    const sql =
      typeof command === "object" && command && "text" in command ? command.text : command;
    const result = query(...args);
    if (
      !paused &&
      typeof sql === "string" &&
      sql.startsWith("select") &&
      matches(sql, parameters)
    ) {
      paused = true;
      return Promise.resolve(result).then(async (rows) => {
        started.resolve();
        await resume.promise;
        return rows;
      });
    }
    return result;
  });
  return {
    started: started.promise,
    release() {
      resume.resolve();
      mock.mockRestore();
    },
  };
}
