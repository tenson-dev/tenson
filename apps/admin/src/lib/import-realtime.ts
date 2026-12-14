import type { ImportCompletedPayload, ImportProgressPayload } from "@workspace/shared";

export type ImportRealtimeEvent =
  | { readonly type: "progress"; readonly payload: ImportProgressPayload }
  | { readonly type: "completed"; readonly payload: ImportCompletedPayload };

type ImportRealtimeListener = (event: ImportRealtimeEvent) => void;

const listeners = new Set<ImportRealtimeListener>();

export function emitImportRealtimeEvent(event: ImportRealtimeEvent): void {
  for (const listener of Array.from(listeners)) {
    listener(event);
  }
}

export function subscribeImportRealtimeEvents(listener: ImportRealtimeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
