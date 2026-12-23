export const base = "/api/agents/{agentId}/threads/{threadId}/attachments";
export const ready = {
  fileStatus: "ready",
  probeStatus: "not_required",
  facts: null,
  processingMode: "text",
  canSend: true,
  reasonCode: null,
} as const;

export const candidates = [41, 42].map((id) => ({
  id,
  fileId: id,
  originalName: `item-${id}.txt`,
  mimeType: "text/plain",
  sizeBytes: 4,
  uploaderName: "Editor",
  uploaderArchived: false,
  createdAt: "2026-12-01T12:00:00.000Z",
  source: "general_attachment" as const,
  restriction: null,
  ...ready,
}));
