import { EventEmitter } from "node:events";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createOpenApiDocument } from "../app-routes";
import { installGracefulShutdown } from "./bootstrap";

describe("Backend process host & static OpenAPI assembly", () => {
  it("enforces canonical shutdown order (markDraining -> HTTP server -> runtime -> flushTelemetry -> backing stores -> exit) and ignores duplicate signals", async () => {
    const events: string[] = [];
    const emitter = new EventEmitter();

    let exitCalls = 0;
    const handle = installGracefulShutdown({
      signalTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
      markDraining() {
        events.push("markDraining");
      },
      server: {
        close(cb) {
          events.push("server.close:start");
          setTimeout(() => {
            events.push("server.close:done");
            cb?.();
          }, 10);
        },
      },
      async closeRuntime() {
        events.push("runtime.close:start");
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push("runtime.close:done");
      },
      async flushTelemetry() {
        events.push("telemetry.flush");
      },
      async closeStores() {
        events.push("stores.close");
      },
      exit(code) {
        exitCalls += 1;
        events.push(`exit:${code}`);
      },
    });

    try {
      emitter.emit("SIGTERM");
      emitter.emit("SIGINT");
      await handle.shutdown();

      expect(exitCalls).toBe(1);
      expect(events).toEqual([
        "markDraining",
        "server.close:start",
        "server.close:done",
        "runtime.close:start",
        "runtime.close:done",
        "telemetry.flush",
        "stores.close",
        "exit:0",
      ]);
    } finally {
      handle.uninstall();
    }
  });

  it("forces exit with code 1 when global shutdown watchdog timeout expires", async () => {
    const emitter = new EventEmitter();
    const exitCodes: number[] = [];

    const handle = installGracefulShutdown({
      signalTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
      shutdownTimeoutMs: 40,
      closeRuntime: () => new Promise<void>(() => {}),
      closeStores: async () => {},
      exit(code) {
        exitCodes.push(code);
      },
    });

    try {
      emitter.emit("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(exitCodes).toEqual([1]);
    } finally {
      handle.uninstall();
    }
  });

  it("never imports or invokes database migration runners inside apps/api production source files", () => {
    const apiSrcDir = resolve(import.meta.dirname, "..");
    const forbiddenMigrationRef =
      /\b(?:migrateDatabase|runDatabaseMigrations)\b|drizzle-orm\/node-postgres\/migrator|migrate-cli/;

    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        const fullPath = resolve(dir, entry);
        const stat = statSync(fullPath);
        if (stat.isDirectory()) {
          if (entry === "test-utils") continue;
          files.push(...walk(fullPath));
        } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
          files.push(fullPath);
        }
      }
      return files;
    };

    for (const filePath of walk(apiSrcDir)) {
      const source = readFileSync(filePath, "utf8");
      expect(
        source,
        `Forbidden runtime migration reference in apps/api source: ${filePath}`,
      ).not.toMatch(forbiddenMigrationRef);
    }
  });

  it("drains long-lived SSE connections after starting server.close so active streams never deadlock shutdown", async () => {
    const events: string[] = [];
    const emitter = new EventEmitter();
    let releaseServerClose: (() => void) | null = null;

    const handle = installGracefulShutdown({
      signalTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
      server: {
        close(cb) {
          events.push("server.close:start");
          // Simulates Node http.Server waiting until open SSE responses end
          releaseServerClose = () => {
            events.push("server.close:done");
            cb?.();
          };
        },
      },
      async drainConnections() {
        events.push("drainConnections");
        releaseServerClose?.();
      },
      async closeRuntime() {
        events.push("runtime.close");
      },
      async closeStores() {
        events.push("stores.close");
      },
      exit(code) {
        events.push(`exit:${code}`);
      },
    });

    try {
      await handle.shutdown();
      expect(events).toEqual([
        "server.close:start",
        "drainConnections",
        "server.close:done",
        "runtime.close",
        "stores.close",
        "exit:0",
      ]);
    } finally {
      handle.uninstall();
    }
  });

  it("assembles the static OpenAPI 3.1 document cleanly under NODE_ENV=production without Redis or crypto rings", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", undefined);
    vi.stubEnv("REDIS_URL", undefined);
    vi.stubEnv("FIELD_ENCRYPTION_KEY", undefined);
    try {
      const doc = createOpenApiDocument();
      expect(doc.openapi).toBe("3.1.0");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/health");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/monitor/jobs");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/events/stream");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
