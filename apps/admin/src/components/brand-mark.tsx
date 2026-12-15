import type { PublicSettings } from "@workspace/shared/settings";

export function BrandMark({ logoUrl, siteName }: Pick<PublicSettings, "logoUrl" | "siteName">) {
  if (logoUrl) {
    return (
      <img alt="" className="size-8 shrink-0 object-contain" height={32} src={logoUrl} width={32} />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground"
    >
      {Array.from(siteName)[0]?.toUpperCase()}
    </span>
  );
}
