import { type PublicSettings, siteNameSetting } from "@tenson/shared/settings";

type BrandProps = Pick<PublicSettings, "logoUrl" | "siteName">;

// 自定义站点名称后仍沿用站点首字母，避免把 Tenson 字标展示在其他品牌上。
function usesTensonBrand({ logoUrl, siteName }: BrandProps) {
  return !logoUrl && siteName === siteNameSetting.defaultValue;
}

export function AuthBrand(props: BrandProps) {
  if (usesTensonBrand(props)) {
    return (
      <img
        alt={props.siteName}
        className="mx-auto h-8 w-auto"
        height={148}
        src={`${import.meta.env.BASE_URL}tenson.svg`}
        width={700}
      />
    );
  }

  return (
    <div className="flex flex-col items-center gap-2">
      {props.logoUrl ? <BrandMark {...props} /> : null}
      <p className="mb-1.5 text-center text-xs font-medium tracking-widest wrap-anywhere text-muted-foreground">
        {props.siteName}
      </p>
    </div>
  );
}

export function BrandMark(props: BrandProps) {
  const { logoUrl, siteName } = props;
  if (logoUrl || usesTensonBrand(props)) {
    return (
      <img
        alt=""
        className="size-6 shrink-0 object-contain"
        height={24}
        src={logoUrl || `${import.meta.env.BASE_URL}favicon.svg`}
        width={24}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground"
    >
      {Array.from(siteName)[0]?.toUpperCase()}
    </span>
  );
}
