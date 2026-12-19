import { once } from "node:events";

import { serve } from "@hono/node-server";
import { Hono } from "hono";

export type Segment = {
  auth?: string;
  url: string;
  model: string;
  bytes: number;
  format: string;
};

export async function transcriptionEndpoint(
  reply: (segment: Segment) => Promise<{ text: string; usage?: Record<string, unknown> }>,
) {
  const app = new Hono();
  app.post("/v1/audio/transcriptions", async (c) => {
    const { model, file } = await c.req.parseBody();
    if (typeof model !== "string" || !(file instanceof File) || file.type !== "audio/wav")
      return c.body(null, 400);
    const format = await file.slice(0, 4).text();
    if (format !== "RIFF") return c.body(null, 400);
    return c.json(
      await reply({
        auth: c.req.header("authorization"),
        url: c.req.path,
        model,
        bytes: file.size,
        format,
      }),
    );
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test ASR did not start");
  return {
    host: "127.0.0.1:" + address.port,
    close: () => {
      server.close();
    },
  };
}
