import { useState, useRef, useEffect } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import type { ModelCatalog } from "./model-catalog";
import type { ModelDiscovery } from "./model-discovery-list";
import type { ModelForm } from "./model-form-sheet";

export function useModelDirectory() {
  const t = useTranslations("agent.models");
  const discovery = useApiAction();
  const [directory, setDirectory] = useState<ModelDiscovery | null>(null);
  const [directoryError, setDirectoryError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function reset() {
    request.current?.abort();
    setDirectory(null);
    setDirectoryError("");
  }
  async function fetchDirectory(form: ModelForm, provider: ModelCatalog["providers"][number]) {
    const { connection, connectionId, type } = form.state.values;
    const controller = new AbortController();
    request.current = controller;
    setDirectoryError("");
    // 获取公开目录不需要发送本地名称、账户信息或密钥。
    const isPublic = provider.directorySource === "public";
    const target = connection
      ? {
          connection: {
            provider: connection.provider,
            baseUrl: connection.baseUrl.trim(),
            accountId: isPublic ? "" : connection.accountId.trim(),
            gatewayId: isPublic ? "" : connection.gatewayId.trim(),
            apiKey: isPublic ? undefined : connection.apiKey.trim() || undefined,
          },
        }
      : { connectionId };
    await discovery.run(
      (api) =>
        api.POST("/api/agents/models/discover", {
          body: { type, ...target },
          signal: controller.signal,
        }),
      {
        fallbackError: t("discoveryFailed"),
        notifyError: (message) => {
          if (!controller.signal.aborted) setDirectoryError(message);
        },
        onSuccess: (data) => {
          if (!data || controller.signal.aborted) return;
          const returned = new Set(data.items.map((item) => item.name));

          // 刷新期间仍可勾选，按响应到达时的选择取交集。
          const selected = form.state.values.selected;
          if (selected.length)
            form.setFieldValue(
              "selected",
              selected.filter((id) => returned.has(id)),
            );
          setDirectory(data);
        },
      },
    );
  }

  return { directory, directoryError, pending: discovery.pending, fetchDirectory, reset };
}
