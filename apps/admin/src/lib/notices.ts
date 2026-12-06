import type { QueryClient } from "@tanstack/react-query";

/**
 * Canonical TanStack Query key prefixes for all Notice admin and inbox queries.
 * Shared across Notice mutations, mark-read actions, and live `notice.published` SSE invalidations.
 */
export const NOTICE_INVALIDATE_KEYS = [
  ["get", "/api/notices"],
  ["get", "/api/notices/{id}"],
  ["get", "/api/notices/inbox"],
  ["get", "/api/notices/inbox/{id}"],
] as const;

export function invalidateNoticeQueries(queryClient: QueryClient): void {
  for (const queryKey of NOTICE_INVALIDATE_KEYS) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
