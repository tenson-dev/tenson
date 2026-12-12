import type { NoticeStatus } from "@workspace/shared";
import { DictBadge, type DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";
import { useTranslations } from "use-intl";

const variants = {
  draft: "secondary",
  published: "success",
  revoked: "warning",
} satisfies Record<NoticeStatus, DictBadgeVariant>;

export function NoticeStatusBadge({ status }: { status: NoticeStatus }) {
  const t = useTranslations("notice");
  return <DictBadge variant={variants[status]}>{t(status)}</DictBadge>;
}
