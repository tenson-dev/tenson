import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { toast } from "@workspace/ui/components/toast";

import { INVALIDATE_SCOPES, invalidateQueryScope } from "./query-keys";

export function noticeWriteParams(notice: ApiComponents["schemas"]["NoticeItem"]) {
  return { path: { id: notice.id }, query: { expectedUpdatedAt: notice.updatedAt } };
}

export function useNoticeWriteOptions() {
  const queryClient = useQueryClient();
  return {
    invalidateKeys: INVALIDATE_SCOPES.notices,
    notifyError(message: string) {
      toast.error(message);
      // 其他人可能已经编辑或发布。刷新列表，保留本次确认或编辑时看到的版本。
      void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);
    },
  };
}
