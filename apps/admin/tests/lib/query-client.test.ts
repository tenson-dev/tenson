import { describe, expect, it, vi } from "vitest";

import { createAdminApiClient } from "@/lib/api/client";
import { createQueryClient } from "@/lib/api/query-client";

describe("Admin HTTP queries", () => {
  it.each([401, 403, 404, 422])("reports HTTP %i without retrying", async (status) => {
    const fetch = vi.fn(async () => new Response(null, { status }));
    const { apiQuery } = createAdminApiClient({ baseUrl: "https://admin.example", fetch }, "query");
    const queryClient = createQueryClient();

    await expect(
      queryClient.query(apiQuery.queryOptions("get", "/api/settings")),
    ).rejects.toMatchObject({ statusCode: status });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("retries a transient HTTP failure and returns the recovered data", async () => {
    const fetch = vi
      .fn(async () => Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { apiQuery } = createAdminApiClient({ baseUrl: "https://admin.example", fetch }, "query");

    await expect(
      createQueryClient().query({
        ...apiQuery.queryOptions("get", "/api/settings"),
        retryDelay: 0,
      }),
    ).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
