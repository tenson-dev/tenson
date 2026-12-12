import { RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@workspace/ui/components/button";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslations } from "use-intl";

export interface RefreshButtonProps {
  onRefresh: () => void | Promise<unknown>;
  refreshing?: boolean;
  disabled?: boolean;
  label?: string;
  size?: "sm" | "xs";
  className?: string;
}

/**
 * Standard page-header / panel refresh button with consistent outline styling,
 * spinning refresh icon, and disabled state while fetching.
 */
export function RefreshButton({
  onRefresh,
  refreshing = false,
  disabled = false,
  label,
  size = "sm",
  className,
}: RefreshButtonProps) {
  const t = useTranslations("shell");

  return (
    <Button
      aria-busy={refreshing || undefined}
      className={className}
      disabled={disabled || refreshing}
      onClick={() => {
        void onRefresh();
      }}
      size={size}
      type="button"
      variant="outline"
    >
      <HugeiconsIcon
        aria-hidden
        className={cn(refreshing && "animate-spin")}
        icon={RefreshIcon}
        size={size === "xs" ? 12 : 14}
        strokeWidth={1.8}
      />
      {label ?? t("refresh")}
    </Button>
  );
}
