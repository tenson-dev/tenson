import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import {
  apiQueryKey,
  AUTHZ_QUERY_KEY,
  DICT_LOOKUP_QUERY_KEY,
  INVALIDATE_SCOPES,
  invalidateQueryScope,
} from "./query-keys";

describe("OpenAPI-typed query keys and cross-resource invalidation registry", () => {
  it("captures cross-resource invalidation edges for users, departments, dictionaries, notices, jobs, and cache", () => {
    expect(INVALIDATE_SCOPES.users).toContainEqual(["get", "/api/users"]);
    expect(INVALIDATE_SCOPES.users).toContainEqual(AUTHZ_QUERY_KEY);
    expect(INVALIDATE_SCOPES.users).toContainEqual(["get", "/api/roles"]);
    expect(INVALIDATE_SCOPES.users).toContainEqual(["get", "/api/monitor/online"]);

    expect(INVALIDATE_SCOPES.departments).toContainEqual(["get", "/api/departments"]);
    expect(INVALIDATE_SCOPES.departments).toContainEqual(AUTHZ_QUERY_KEY);
    expect(INVALIDATE_SCOPES.departments).toContainEqual(["get", "/api/users"]);
    expect(INVALIDATE_SCOPES.departments).toContainEqual(["get", "/api/roles"]);
    expect(INVALIDATE_SCOPES.departments).toContainEqual(["get", "/api/monitor/online"]);

    expect(INVALIDATE_SCOPES.roles).toContainEqual(["get", "/api/roles"]);
    expect(INVALIDATE_SCOPES.roles).toContainEqual(AUTHZ_QUERY_KEY);
    expect(INVALIDATE_SCOPES.roles).toContainEqual(["get", "/api/users"]);

    expect(INVALIDATE_SCOPES.dictionaryItems).toContainEqual(["get", "/api/dictionaries"]);
    expect(INVALIDATE_SCOPES.dictionaryItems).toContainEqual([
      "get",
      "/api/dictionaries/{typeId}/items",
    ]);
    expect(INVALIDATE_SCOPES.dictionaryItems).toContainEqual(DICT_LOOKUP_QUERY_KEY);

    expect(INVALIDATE_SCOPES.notices).toContainEqual(["get", "/api/notices/inbox"]);
    expect(INVALIDATE_SCOPES.notices).toContainEqual(["get", "/api/notices/inbox/{id}"]);

    expect(INVALIDATE_SCOPES.jobs).toContainEqual(["get", "/api/monitor/jobs"]);
    expect(INVALIDATE_SCOPES.jobs).toContainEqual(["get", "/api/monitor/job-logs"]);

    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/overview"]);
    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/keys"]);
    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/value"]);
  });

  it("builds typed query keys and invalidates every key in a scope", async () => {
    expect(apiQueryKey("/api/users")).toEqual(["get", "/api/users"]);
    expect(
      apiQueryKey("/api/dictionaries/by-code/{code}", {
        params: { path: { code: "sys_user_status" } },
      }),
    ).toEqual([
      "get",
      "/api/dictionaries/by-code/{code}",
      { params: { path: { code: "sys_user_status" } } },
    ]);

    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);

    expect(spy).toHaveBeenCalledTimes(INVALIDATE_SCOPES.notices.length);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["get", "/api/notices/inbox"] });
  });
});
