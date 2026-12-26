import { createSerializationAdapter } from "@tanstack/react-router";
import { createStart } from "@tanstack/react-start";

import { ApiHttpError } from "./lib/api/api-error";

export const startInstance = createStart(() => ({
  serializationAdapters: [
    createSerializationAdapter({
      key: "admin-http-error",
      test: (error): error is ApiHttpError => error instanceof ApiHttpError,
      // Keep diagnostics visible after hydration without serializing the upstream response body.
      toSerializable: ({ statusCode, requestId }) => ({ statusCode, requestId }),
      fromSerializable: ({ statusCode, requestId }) => new ApiHttpError(statusCode, requestId),
    }),
  ],
}));
