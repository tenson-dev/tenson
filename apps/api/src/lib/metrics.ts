import { createHash, timingSafeEqual } from "node:crypto";

import { PrometheusExporter, PrometheusSerializer } from "@opentelemetry/exporter-prometheus";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import type { DbPool } from "@workspace/db";
import { Queue } from "bullmq";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { Redis } from "ioredis";

import type { RealtimeEventHub } from "../modules/events/hub";
import { BULLMQ_KEY_PREFIX, QUEUE_NAMES } from "./bullmq";
import { createOtlpMetricReader, logger } from "./observability";
import type { AppBindings } from "./openapi";

export interface MetricsOptions {
  token?: string;
  serviceName?: string;
  otlpEndpoint?: string;
  otlpHeaders?: string;
}

const METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "CONNECT",
  "TRACE",
]);
const QUEUE_STATES = ["waiting", "prioritized", "delayed", "waiting-children", "failed"] as const;
const digest = (value: string) => createHash("sha256").update(value).digest();

export function createApiMetrics(
  options: MetricsOptions | undefined,
  { pool, redis, eventHub }: { pool: DbPool; redis: Redis; eventHub: RealtimeEventHub },
) {
  if (!options?.token && !options?.otlpEndpoint) return;

  const token = options.token ? digest(options.token) : undefined;
  const prometheus = token ? new PrometheusExporter({ preventServerStart: true }) : undefined;
  const otlp = createOtlpMetricReader(options.otlpEndpoint, options.otlpHeaders);
  const provider = new MeterProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName ?? "tanstack-admin-api",
    }),
    readers: [prometheus, otlp].filter((reader) => reader !== undefined),
  });
  const meter = provider.getMeter("tanstack-admin.api");
  const requests = meter.createCounter("http.server.requests", {
    description: "HTTP requests by status and route",
  });
  const duration = meter.createHistogram("http.server.request.duration", {
    description: "HTTP response latency, measured until response headers",
    unit: "s",
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] },
  });
  meter.createObservableGauge("db.pool.active").addCallback((result) => {
    result.observe(pool.totalCount - pool.idleCount);
  });
  meter.createObservableGauge("db.pool.waiting").addCallback((result) => {
    result.observe(pool.waitingCount);
  });
  meter.createObservableGauge("sse.connections.active").addCallback((result) => {
    result.observe(eventHub.getActiveConnectionCount());
  });

  // Sampling uses a shared Redis connection with a short command deadline so scrapes
  // continue to return process metrics if Redis is unavailable.
  const sampler = redis.duplicate({
    enableOfflineQueue: false,
    commandTimeout: 1_000,
    maxRetriesPerRequest: 0,
  });
  sampler.on("error", (err) =>
    logger.warn({ err, scope: "metrics" }, "Metrics Redis connection failed"),
  );
  const queues = Object.values(QUEUE_NAMES).map((name) => {
    const queue = new Queue(name, {
      connection: sampler,
      prefix: BULLMQ_KEY_PREFIX,
      skipMetasUpdate: true,
    });
    queue.on("error", (err) =>
      logger.warn({ err, scope: "metrics", queue: name }, "Metrics queue sampling failed"),
    );
    return queue;
  });

  const redisRequests = meter.createObservableCounter("redis.cache.lookups", {
    description: "Redis-wide keyspace lookups by outcome",
  });
  redisRequests.addCallback(async (result) => {
    if (sampler.status !== "ready") return;
    const info = await sampler.info("stats");
    const hits = info.match(/^keyspace_hits:(\d+)\r?$/mu)?.[1];
    const misses = info.match(/^keyspace_misses:(\d+)\r?$/mu)?.[1];
    if (hits !== undefined) result.observe(Number(hits), { result: "hit" });
    if (misses !== undefined) result.observe(Number(misses), { result: "miss" });
  });

  const jobs = meter.createObservableGauge("bullmq.jobs", {
    description: "Job count by queue and state",
  });
  jobs.addCallback(async (result) => {
    if (sampler.status !== "ready") return;
    await Promise.allSettled(
      queues.map(async (queue) => {
        // BullMQ moves waiting jobs to a separate list when a queue is paused.
        const [counts, paused] = await Promise.all([
          queue.getJobCounts(...QUEUE_STATES),
          sampler.llen(queue.toKey("paused")),
        ]);
        for (const state of QUEUE_STATES)
          result.observe(counts[state] ?? 0, { queue: queue.name, state });
        result.observe(paused, { queue: queue.name, state: "paused" });
      }),
    );
  });

  const middleware: MiddlewareHandler<AppBindings> = async (c, next) => {
    const start = performance.now();
    await next();
    if (c.req.path === "/metrics") return;
    const method = c.req.method;
    const labels = {
      method: METHODS.has(method) ? method : "_OTHER",
      route: routePath(c) ?? "unmatched",
      status: c.res.status,
    };
    requests.add(1, labels);
    duration.record((performance.now() - start) / 1_000, labels);
  };

  const serializer = new PrometheusSerializer();
  const scrape =
    prometheus && token
      ? async (authorization: string | undefined) => {
          const supplied = authorization?.match(/^Bearer (\S+)$/iu)?.[1];
          if (!supplied || !timingSafeEqual(digest(supplied), token)) return;
          const { resourceMetrics, errors } = await prometheus.collect();
          if (errors.length)
            logger.warn({ errors, scope: "metrics" }, "Metric collection was incomplete");
          return serializer.serialize(resourceMetrics);
        }
      : undefined;

  return {
    middleware,
    scrape,
    async close() {
      try {
        await provider.shutdown();
      } finally {
        await Promise.allSettled(queues.map((queue) => queue.close()));
        sampler.disconnect();
      }
    },
  };
}
