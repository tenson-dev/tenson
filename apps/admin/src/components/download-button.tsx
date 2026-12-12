import { Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@workspace/ui/components/button";

interface DownloadButtonProps {
  children: string;
  disabled: boolean;
  onDownload: () => Promise<void>;
}

export function DownloadButton({ children, disabled, onDownload }: DownloadButtonProps) {
  return (
    <Button
      disabled={disabled}
      onClick={() => void onDownload()}
      size="xs"
      type="button"
      variant="outline"
    >
      <HugeiconsIcon aria-hidden className="mr-1 size-3.5" icon={Download04Icon} strokeWidth={2} />
      {children}
    </Button>
  );
}
