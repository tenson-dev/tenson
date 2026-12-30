import { cn } from "@tenson/ui/lib/utils";

export function AuthPageHeading({
  title,
  description,
  align = "start",
}: {
  title: string;
  description?: string;
  align?: "start" | "center";
}) {
  return (
    <div className={cn("space-y-1", align === "center" && "text-center")}>
      <h1 className="text-xl leading-snug font-semibold tracking-[-0.025em] text-foreground">
        {title}
      </h1>
      {description ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}
