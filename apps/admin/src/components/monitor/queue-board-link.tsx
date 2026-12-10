import { buttonVariants } from "@workspace/ui/components/button";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslations } from "use-intl";

import { useAuthz } from "../../lib/authz";

export const QUEUE_BOARD_PATH = "/api/monitor/queues" as const;

/**
 * Super Admin-only entry link to the protected `@bull-board/hono` queue dashboard.
 * Completely hidden from non-Super-Admin Users regardless of held Permissions.
 */
export function QueueBoardLink({ className }: { className?: string }) {
  const t = useTranslations("operations");
  const authz = useAuthz();
  if (!authz?.isSuperAdmin) {
    return null;
  }

  return (
    <a
      className={cn(buttonVariants({ variant: "outline", size: "sm" }), className)}
      href={QUEUE_BOARD_PATH}
      rel="noopener noreferrer"
      target="_blank"
    >
      {t("queueBoard")}
    </a>
  );
}
