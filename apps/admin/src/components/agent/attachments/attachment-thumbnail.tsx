import type { MessageAttachmentView } from "@tenson/shared";
import { useEffect, useRef, useState } from "react";

import { apiFetchClient } from "../../../lib/api/client";
import { useAgentId } from "../shared/agent-context";
export function AttachmentThumbnail({ image }: { image: Blob }) {
  const thumbnail = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(image);
    thumbnail.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return <img ref={thumbnail} alt="" className="size-12 shrink-0 rounded-md object-contain" />;
}

type FileView = MessageAttachmentView | { unavailable: true };
type Thumbnail = Blob | NonNullable<MessageAttachmentView["previewError"]> | "UNAVAILABLE";

// Keep the signed URL out of the DOM. As with the full preview, load the
// private object without credentials and render only a local object URL.
async function readThumbnail(url: string, signal: AbortSignal): Promise<Thumbnail> {
  try {
    const response = await fetch(url, { signal, cache: "no-store", credentials: "omit" });
    if (!response.ok) return "PREVIEW_FAILED";
    return await response.blob();
  } catch {
    signal.throwIfAborted();
    return "PREVIEW_FAILED";
  }
}

export function useThumbnails(
  threadId: string,
  messageId: string,
  files: FileView[],
  canRead: boolean,
) {
  const agentId = useAgentId();
  const list = useRef<HTMLOListElement>(null);
  const [thumbnails, setThumbnails] = useState(new Map<number, Thumbnail>());
  useEffect(() => {
    const images = files.filter(
      (file): file is MessageAttachmentView => "kind" in file && file.kind === "image",
    );
    const element = list.current;
    if (!canRead || !images.length || !element) return;
    const controller = new AbortController();
    const { signal } = controller;
    let expires = 0;
    let timer: number;
    let visible = false;
    let loading = false;
    let initial = true;
    const ids = images.map((image) => image.fileId);
    let visibleIds = ids;
    async function load() {
      const fromHistory =
        initial &&
        images.every(
          (file) =>
            file.previewError ||
            (file.previewUrl && file.expiresAt && Date.parse(file.expiresAt) > Date.now()),
        );
      initial = false;
      if (fromHistory) return images;
      const result = await apiFetchClient.POST(
        "/api/agents/{agentId}/threads/{threadId}/attachments/previews",
        {
          params: { path: { agentId, threadId } },
          body: { messageId, attachmentIds: visibleIds },
          signal,
          cache: "no-store",
        },
      );
      if (result.data) {
        visibleIds = result.data.map(({ fileId }) => fileId);
        return result.data;
      }
      const error =
        result.response.status === 403
          ? "UNAVAILABLE"
          : result.error?.messageKey === "errors.storageQuotaExceeded"
            ? "STORAGE_LIMIT"
            : "PREVIEW_FAILED";
      return visibleIds.map<{ fileId: number; previewError: Exclude<Thumbnail, Blob> }>(
        (fileId) => ({
          fileId,
          previewError: error,
        }),
      );
    }
    async function refresh() {
      window.clearTimeout(timer);
      if (!visible || document.hidden || loading || signal.aborted || expires === Infinity) return;
      if (expires > Date.now()) {
        timer = window.setTimeout(() => void refresh(), expires - Date.now());
        return;
      }
      loading = true;
      // Renewal omits revoked references. Never reuse their old names, links or blobs.
      const next = new Map<number, Thumbnail>(ids.map((id) => [id, "UNAVAILABLE"]));
      try {
        const views = await load();
        expires = Infinity;
        await Promise.all(
          views.map(async (file) => {
            if ("previewError" in file && file.previewError)
              next.set(file.fileId, file.previewError);
            else if ("previewUrl" in file && file.previewUrl && file.expiresAt) {
              expires = Math.min(expires, Date.parse(file.expiresAt));
              next.set(file.fileId, await readThumbnail(file.previewUrl, signal));
            }
          }),
        );
        if (!signal.aborted) setThumbnails(next);
      } catch {
        for (const id of visibleIds) next.set(id, "PREVIEW_FAILED");
        if (!signal.aborted) setThumbnails(next);
      } finally {
        loading = false;
      }
      if (!signal.aborted && visible && Number.isFinite(expires) && expires > Date.now())
        timer = window.setTimeout(() => void refresh(), expires - Date.now());
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry!.isIntersecting;
      void refresh();
    });
    observer.observe(element);
    const update = () => void refresh();
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      observer.disconnect();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [agentId, threadId, messageId, files, canRead]);
  return { list, thumbnails };
}
