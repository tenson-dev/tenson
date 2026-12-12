import type { NoticeItemDto } from "../../src/modules/notices/schema";

export function writeNoticeUrl(
  notice: Pick<NoticeItemDto, "id" | "updatedAt">,
  action?: "publish" | "revoke",
) {
  const path = "/api/notices/" + notice.id + (action ? "/" + action : "");
  return path + "?" + new URLSearchParams({ expectedUpdatedAt: notice.updatedAt });
}
