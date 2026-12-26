import { EventEmitter } from "node:events";
import { setImmediate, setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { createOpenApiDocument } from "../../../src/app-routes";
import { logger } from "../../../src/lib/infra/observability";
import {
  installGracefulShutdown,
  installProcessCrashHandlers,
  warnOnProductionHttp,
} from "../../../src/lib/runtime/bootstrap";

describe("Backend process host & static OpenAPI assembly", () => {
  it.each([
    ["production", "http://admin.internal", true],
    ["production", "https://admin.example.com", false],
    ["development", "http://localhost:3000", false],
    ["test", "http://localhost:3000", false],
  ] as const)(
    "warns about Session cookies only on production HTTP (%s, %s)",
    (NODE_ENV, APP_URL, expected) => {
      using warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      warnOnProductionHttp({ NODE_ENV, APP_URL });
      if (expected) {
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ event: "insecure_session_cookie", secure: false }),
          expect.stringMatching(/APP_URL.*HTTP.*__Host-.*Secure.*disabled/u),
        );
      } else {
        expect(warn).not.toHaveBeenCalled();
      }
    },
  );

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
        await delay(10);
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
      await delay(100);
      expect(exitCodes).toEqual([1]);
    } finally {
      handle.uninstall();
    }
  });

  it.each(["HTTP", "SSE"])("waits for both HTTP and SSE when %s finishes first", async (first) => {
    const emitter = new EventEmitter();
    const http = Promise.withResolvers<void>();
    const streams = Promise.withResolvers<void>();
    const close = vi.fn((callback?: () => void) => http.promise.then(callback));
    const drainConnections = vi.fn(() => streams.promise);
    const closeRuntime = vi.fn(async () => {});
    const closeStores = vi.fn(async () => {});
    const exit = vi.fn();

    const handle = installGracefulShutdown({
      signalTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
      server: { close },
      drainConnections,
      closeRuntime,
      closeStores,
      exit,
    });

    try {
      const shutdown = handle.shutdown();
      expect(close).toHaveBeenCalledOnce();
      expect(drainConnections).toHaveBeenCalledOnce();
      const [early, late] = first === "HTTP" ? [http, streams] : [streams, http];
      early.resolve();
      await setImmediate();
      expect(closeRuntime).not.toHaveBeenCalled();
      late.resolve();
      await shutdown;
      expect(closeRuntime).toHaveBeenCalledOnce();
      expect(closeRuntime).toHaveBeenCalledBefore(closeStores);
      expect(closeStores).toHaveBeenCalledBefore(exit);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      http.resolve();
      streams.resolve();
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
      expect(Object.keys(doc.paths ?? {})).toContain("/readyz");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/monitor/jobs");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/events/stream");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("routes unhandledRejection and uncaughtException into a single fatal callback", () => {
    const emitter = new EventEmitter();
    const fatalOrigins: string[] = [];
    const handle = installProcessCrashHandlers({
      logPrefix: "[test]",
      processTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
      onFatal: (_error, origin) => {
        fatalOrigins.push(origin);
      },
    });

    try {
      emitter.emit("unhandledRejection", new Error("boom-promise"));
      emitter.emit("uncaughtException", new Error("boom-sync"));
      expect(fatalOrigins).toEqual(["unhandledRejection"]);
    } finally {
      handle.uninstall();
    }
  });
});
