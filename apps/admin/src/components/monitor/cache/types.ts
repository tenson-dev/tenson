import type { ApiComponents } from "@tenson/api-client";

import type { UseConfirmActionResult } from "../../../lib/hooks/confirm-action";

export type CacheNamespaceDescriptor = ApiComponents["schemas"]["CacheNamespaceDescriptor"];

export type CacheKeyItem = ApiComponents["schemas"]["CacheKeyItem"];

export type CacheNamespaceId = CacheNamespaceDescriptor["id"];

export type CacheConfirmAction =
  | { kind: "key"; item: CacheKeyItem }
  | { kind: "namespace"; spec: CacheNamespaceDescriptor };

export interface KeyActionProps {
  activeNamespaceSpec: CacheNamespaceDescriptor | null;
  canDeleteCache: boolean;
  copiedKey: string | null;
  handleCopyKey: (displayKey: string) => Promise<void>;
  deleteConfirm: UseConfirmActionResult<CacheConfirmAction>;
}
