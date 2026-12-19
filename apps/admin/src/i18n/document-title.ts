import type { PublicSettings } from "@tenson/shared/settings";

import { createAdminTranslator } from "./messages";

type AdminTitleContext = {
  publicSettings: PublicSettings;
  regional: Parameters<typeof createAdminTranslator>[0];
};

export type PageTitleKey = Parameters<ReturnType<typeof createAdminTranslator>>[0];

export function getAdminDocumentTitle(
  { regional, publicSettings }: AdminTitleContext,
  titleKey?: PageTitleKey,
): string {
  return titleKey
    ? `${createAdminTranslator(regional)(titleKey)} - ${publicSettings.siteName}`
    : publicSettings.siteName;
}
