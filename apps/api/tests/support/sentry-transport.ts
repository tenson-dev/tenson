import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";

export function createInMemorySentryTransport() {
  const events: ErrorEvent[] = [];

  const transport: NonNullable<NodeOptions["transport"]> = (options) =>
    Sentry.createTransport(options, async (request) => {
      const text =
        typeof request.body === "string"
          ? request.body
          : Buffer.from(request.body).toString("utf8");

      for (const line of text.split("\n").filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as { type?: string } & ErrorEvent;
          if (parsed && ("exception" in parsed || "message" in parsed) && !("type" in parsed)) {
            events.push(parsed);
          }
        } catch {
          // Ignore non-JSON envelope segments.
        }
      }

      return { statusCode: 200 };
    });

  return {
    transport,
    events,
  };
}
