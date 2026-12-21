import { ThumbsDownIcon, ThumbsUpIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import { Button } from "../components/button";

type Rating = "up" | "down";

export function FeedbackActions({
  labels,
  rating,
  onChange,
  disabled,
}: {
  labels: Record<Rating, string>;
  rating?: Rating;
  onChange: (rating?: Rating) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex gap-1">
      {(["up", "down"] as const).map((value) => (
        <Button
          key={value}
          type="button"
          variant={rating === value ? "secondary" : "ghost"}
          size="icon-sm"
          disabled={disabled}
          aria-label={labels[value]}
          title={labels[value]}
          aria-pressed={rating === value}
          onClick={() => onChange(rating === value ? undefined : value)}
        >
          <HugeiconsIcon aria-hidden="true" icon={value === "up" ? ThumbsUpIcon : ThumbsDownIcon} />
        </Button>
      ))}
    </div>
  );
}
