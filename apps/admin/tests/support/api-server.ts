import type { ApiPaths, ApiComponents } from "@tenson/api-client";
import { setupServer } from "msw/node";
import { createOpenApiHttp } from "openapi-msw";
import { afterAll, afterEach } from "vitest";

export const api = createOpenApiHttp<ApiPaths>({ baseUrl: location.origin });
export const server = setupServer(
  api.get("/api/agents/available", ({ response }) =>
    response(200).json([{ slug: "copilot", name: "Copilot", description: "" }]),
  ),
  api.untyped.options(
    "https://storage.example/:id",
    () =>
      new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": location.origin,
          "Access-Control-Allow-Methods": "PUT, GET",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      }),
  ),
);
export const calls: Request[] = [];

export function requestPaths(method: string) {
  return calls
    .filter((call) => call.method === method)
    .map(({ url }) => {
      const { pathname, search } = new URL(url);
      return pathname + search;
    });
}

// openapi-fetch captures fetch when the Admin client is imported.
server.listen({ onUnhandledFrame: "error" });
server.events.on("request:start", ({ request }) => {
  calls.push(request);
});
afterEach(() => {
  server.resetHandlers();
  calls.length = 0;
});
afterAll(() => server.close());

export function presignedUpload(fileId: number): ApiComponents["schemas"]["PresignUploadResponse"] {
  return {
    fileId,
    uploadUrl: `https://storage.example/${fileId}`,
    headers: {},
    method: "PUT",
    expiresAt: "2026-12-12T00:38:00.000Z",
    expiresInSeconds: 300,
  };
}

export function agentCapabilities(
  overrides: Partial<ApiComponents["schemas"]["AgentCapabilities"]> = {},
) {
  return api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
    response(200).json({
      chatReady: true,
      allowSessionModelOverride: false,
      defaultChat: null,
      models: [],
      memoryEnabled: false,
      transcriptionEnabled: false,
      ...overrides,
    }),
  );
}

export function agentAttachmentCapabilities() {
  return api.get(
    "/api/agents/{agentId}/threads/{threadId}/attachments/capabilities",
    ({ response }) =>
      response(200).json({
        maxFiles: 5,
        maxSizeBytes: 20 * 1024 * 1024,
        formats: [
          { mimeType: "text/plain", extensions: [".txt"], processingMode: "text" },
          { mimeType: "application/pdf", extensions: [".pdf"], processingMode: "pdfText" },
          { mimeType: "image/gif", extensions: [".gif"], processingMode: "image" },
        ],
      }),
  );
}
