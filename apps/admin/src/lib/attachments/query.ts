import { hashKey, type QueryKey } from "@tanstack/react-query";

import { useAuthz } from "../auth/authz";

export function useAttachmentQueryOptions() {
  const authz = useAuthz();
  return {
    // 只在本地按 Authorization Snapshot 隔离结果。保留 OpenAPI 查询键供批量失效，
    // 业务 Permission 或 Data Scope 变化时，已打开的页面也要重新向服务端查询。
    queryKeyHashFn: (key: QueryKey) => hashKey([key, authz]),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  };
}
