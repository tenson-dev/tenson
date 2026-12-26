import { describe, expect, it, vi } from "vitest";

import { createAdminApiClient } from "@/lib/api/client";
import { connectBrowserSession } from "@/lib/auth/session-sync";

describe("browser Session responses", () => {
  it("leaves credential failures and 403 alone, and handles concurrent Session 401s once", async () => {
    const expire = vi.fn();
    const changed = vi.fn();
    const close = connectBrowserSession(expire, changed);
    const denied = Promise.withResolvers<Response>();
    const deniedAgain = Promise.withResolvers<Response>();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockReturnValueOnce(denied.promise)
      .mockReturnValueOnce(deniedAgain.promise);
    const { fetchClient } = createAdminApiClient({ baseUrl: "https://admin.example", fetch });

    try {
      await fetchClient.POST("/api/auth/sign-in", {
        body: { username: "alice", password: "wrong" },
      });
      await fetchClient.GET("/api/settings");
      expect(expire).not.toHaveBeenCalled();

      const requests = [fetchClient.GET("/api/settings"), fetchClient.GET("/api/me")];
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
      denied.resolve(new Response(null, { status: 401 }));
      deniedAgain.resolve(new Response(null, { status: 401 }));
      await Promise.all(requests);
      expect(expire).toHaveBeenCalledOnce();
      expect(changed).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });
});
