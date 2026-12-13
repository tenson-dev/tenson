import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@workspace/ui/components/button";
import type { useUiLabels } from "@workspace/ui/lib/labels";
import type { ComponentProps, ReactNode } from "react";

export interface RendererProps {
  content: Blob;
  labels: ReturnType<typeof useUiLabels<"filePreview">>;
  onError: () => void;
}

export function PreviewButton({
  icon,
  label,
  onClick,
}: {
  icon: ComponentProps<typeof HugeiconsIcon>["icon"];
  label: string;
  onClick?: () => void;
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      title={label}
      aria-label={label}
      disabled={!onClick}
      onClick={onClick}
    >
      <HugeiconsIcon icon={icon} aria-hidden="true" />
    </Button>
  );
}

export function PreviewControls({ children }: { children: ReactNode }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-t bg-background px-3 py-2">
      {children}
    </footer>
  );
}
