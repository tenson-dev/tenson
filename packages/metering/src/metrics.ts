export const METRIC_CODES = [
  "api.requests",
  "export.rows",
  "storage.bytes",
  "ai.requests",
  "ai.tokens",
  "eval.judge",
] as const;
export type MetricCode = (typeof METRIC_CODES)[number];
