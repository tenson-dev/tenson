import { Skeleton } from "@tenson/ui/components/skeleton";

export function SettingsPanelSkeleton({
  label,
  rows = 3,
  variant = "rows",
}: {
  label: string;
  rows?: number;
  variant?: "rows" | "cards";
}) {
  if (variant === "cards") {
    return (
      <div className="max-w-3xl space-y-5 2xl:max-w-5xl">
        <output className="sr-only">{label}</output>
        <div className="space-y-2 border-b pb-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="grid items-start gap-4 2xl:grid-cols-2">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="overflow-hidden rounded-xl border bg-card shadow-2xs">
              <div className="flex items-center gap-3 border-b px-5 py-3.5">
                <Skeleton className="size-8 rounded-lg" />
                <Skeleton className="h-4 w-28" />
              </div>
              <div className="space-y-4 p-5">
                <Skeleton className="h-9 w-full rounded-lg" />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Skeleton className="h-9 w-full rounded-lg" />
                  <Skeleton className="h-9 w-full rounded-lg" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl overflow-hidden rounded-xl border bg-card shadow-2xs">
      <output className="sr-only">{label}</output>
      <div className="space-y-2 border-b px-5 py-4 sm:px-6">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="divide-y divide-border/70">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-start sm:gap-x-8 sm:px-6 sm:py-5"
          >
            <div className="space-y-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3.5 w-64 max-w-full" />
            </div>
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}
