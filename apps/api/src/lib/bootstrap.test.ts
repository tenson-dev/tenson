import { EventEmitter } from "node:events";

import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";

import { createOpenApiDocument } from "../app";
import type { RealtimeEventHub } from "../modules/events/hub";
import type { ExportsModule } from "../modules/exports";
import type { JobsModule } from "../modules/jobs";
import type { ObjectStorageClient } from "../modules/storage";
import { createBackgroundRuntime } from "./background-runtime";
import { installGracefulShutdown } from "./bootstrap";

describe("Backend process host & static OpenAPI assembly", () => {
  it("enforces canonical shutdown order (HTTP server -> runtime -> backing stores -> exit) and ignores duplicate signals", async () => {
    const events: string[] = [];
    const emitter = new EventEmitter();

    let exitCalls = 0;
    const handle = installGracefulShutdown({
      signalTarget: emitter as unknown as Pick<NodeJS.Process, "on" | "off">,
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
        "server.close:start",
        "server.close:done",
        "runtime.close:start",
        "runtime.close:done",
        "stores.close",
        "exit:0",
      ]);
    } finally {
      handle.uninstall();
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
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const doc = createOpenApiDocument();
      expect(doc.openapi).toBe("3.1.0");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/health");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/monitor/jobs");
      expect(Object.keys(doc.paths ?? {})).toContain("/api/events/stream");
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it("drains ExportsModule and JobsModule BEFORE closing RealtimeEventHub in BackgroundRuntime.close()", async () => {
    const order: string[] = [];
    const bg = createBackgroundRuntime({
      db: {} as Database,
      redis: {} as Redis,
      fieldCryptoKeyRing: {} as FieldCryptoKeyRing,
      objectStorage: {
        isConfigured: true,
        bucket: "test",
        createPresignedPutUrl: vi.fn(),
        createPresignedGetUrl: vi.fn(),
        putObjectStream: vi.fn(),
        headObject: vi.fn(),
        deleteObjects: vi.fn(),
        close() {
          order.push("objectStorage.close");
        },
      } as unknown as ObjectStorageClient,
      eventHub: {
        drainStreams: async () => {
          order.push("eventHub.drainStreams");
        },
        close: async () => {
          order.push("eventHub.close");
        },
      } as unknown as RealtimeEventHub,
      jobsModule: {
        queueRegistry: {} as JobsModule["queueRegistry"],
        close: async () => {
          order.push("jobsModule.close");
        },
      } as unknown as JobsModule,
      exportsModule: {
        close: async () => {
          order.push("exportsModule.close");
        },
      } as unknown as ExportsModule,
    });

    await bg.close();
    await bg.close(); // Idempotent

    expect(order).toEqual([
      "exportsModule.close",
      "jobsModule.close",
      "eventHub.close",
      "objectStorage.close",
    ]);
  });
});
