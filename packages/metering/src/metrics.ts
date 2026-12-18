export const METRIC_CODES = ["ai.requests", "ai.tokens", "eval.judge"] as const;
export type MetricCode = (typeof METRIC_CODES)[number];
