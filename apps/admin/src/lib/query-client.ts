import { QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "@workspace/ui/components/toast";

import { getBrowserPresentation } from "../i18n/browser-regional-preferences";
import { ApiHttpError } from "./api-error";

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({
      onError(error) {
        if (
          typeof window !== "undefined" &&
          error instanceof ApiHttpError &&
          error.statusCode === 403
        ) {
          toast.error(getBrowserPresentation().translate("shell.forbiddenTitle"), {
            id: "admin-query-forbidden",
          });
        }
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failures, error) => {
          if (error instanceof ApiHttpError) {
            const { statusCode } = error;
            if (statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 429)
              return false;
          }
          return failures < 1;
        },
      },
    },
  });
}
