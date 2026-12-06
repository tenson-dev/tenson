import { Button } from "@workspace/ui/components/button";
import { cn } from "@workspace/ui/lib/utils";

export interface QueryErrorAlertProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function QueryErrorAlert({
  message,
  onRetry,
  retryLabel = "重试",
  className,
}: QueryErrorAlertProps) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive",
        className,
      )}
      role="alert"
    >
      <span>{message}</span>
      {onRetry ? (
        <Button onClick={onRetry} size="xs" type="button" variant="outline">
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
