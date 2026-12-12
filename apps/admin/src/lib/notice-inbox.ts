import { type QueryClient, type QueryFilters, queryOptions } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import {
  type NoticePublishedPayload,
  type NoticeRevokedPayload,
  REALTIME_EVENT_TYPES,
} from "@workspace/shared";

import { apiFetchClient } from "./api";
import {
  INVALIDATE_SCOPES,
  invalidateQueryScope,
  NOTICE_INBOX_DETAIL_QUERY_KEY,
  NOTICE_INBOX_QUERY_KEY,
} from "./query-keys";

export type NoticePublication = Pick<
  ApiComponents["schemas"]["NoticeInboxItem"],
  "id" | "publicationNumber"
>;

export function noticeInboxDetailOptions({ id, publicationNumber }: NoticePublication) {
  return queryOptions({
    queryKey: [...NOTICE_INBOX_DETAIL_QUERY_KEY, id, publicationNumber],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await apiFetchClient.GET("/api/notices/inbox/{id}", {
        params: { path: { id } },
        signal,
      });
      if (response.status === 404) return null;
      if (error) throw error;
      // A stale inbox row may be opened after republication but before the event reaches this tab.
      return data.publicationNumber === publicationNumber ? data : null;
    },
  });
}

export async function syncNoticeInbox(
  client: QueryClient,
  event: typeof REALTIME_EVENT_TYPES.NOTICE_PUBLISHED | typeof REALTIME_EVENT_TYPES.NOTICE_REVOKED,
  { noticeId, publicationNumber }: NoticePublishedPayload | NoticeRevokedPayload,
) {
  // A new publication can arrive before the withdrawal of the preceding one.
  const expired: QueryFilters = {
    queryKey: [...NOTICE_INBOX_DETAIL_QUERY_KEY, noticeId],
    predicate: ({ queryKey }) => {
      const number = queryKey.at(-1);
      return (
        typeof number === "number" &&
        (event === REALTIME_EVENT_TYPES.NOTICE_REVOKED
          ? number === publicationNumber
          : number < publicationNumber)
      );
    },
  };
  void client.cancelQueries(expired);
  client.setQueriesData(expired, null);

  // The last page can become valid again. Its old total would redirect readers before the new fetch completes.
  client.removeQueries({ queryKey: NOTICE_INBOX_QUERY_KEY, type: "inactive" });
  // Invalidation alone can reuse a pending first request when switching pages or opening the bell.
  await client.cancelQueries({ queryKey: NOTICE_INBOX_QUERY_KEY });
  await invalidateQueryScope(client, INVALIDATE_SCOPES.noticeLists);
}
