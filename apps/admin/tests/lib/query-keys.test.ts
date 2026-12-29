import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import {
  AUTHZ_QUERY_KEY,
  DICT_LOOKUP_QUERY_KEY,
  INVALIDATE_SCOPES,
  invalidateLocalizedQueries,
  invalidateQueryScope,
} from "@/lib/api/query-keys";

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
    expect(INVALIDATE_SCOPES.roles).toContainEqual(["get", "/api/roles/options"]);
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
    expect(INVALIDATE_SCOPES.jobs).toContainEqual(["get", "/api/monitor/jobs/options"]);
    expect(INVALIDATE_SCOPES.jobs).toContainEqual(["get", "/api/monitor/job-logs"]);

    expect(INVALIDATE_SCOPES.diagnostics).toEqual([
      ["get", "/api/monitor/diagnostics/health"],
      ["get", "/api/monitor/diagnostics/storage-inspections"],
      ["get", "/api/monitor/diagnostics/storage-inspections/{id}"],
    ]);

    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/overview"]);
    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/keys"]);
    expect(INVALIDATE_SCOPES.cache).toContainEqual(["get", "/api/monitor/cache/value"]);
  });

  it.each(["agentDefinitions", "agentModels"] as const)(
    "refreshes Evaluation Dataset and Knowledge Base catalog after changes to %s",
    async (scope) => {
      const client = new QueryClient();
      const datasetKey = ["get", "/api/agents/evaluations/datasets"];
      const knowledgeKey = ["get", "/api/agents/knowledge"];
      client.setQueryData(datasetKey, "cached");
      client.setQueryData(knowledgeKey, "cached");
      await invalidateQueryScope(client, INVALIDATE_SCOPES[scope]);
      expect(client.getQueryState(datasetKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(knowledgeKey)?.isInvalidated).toBe(true);
      client.clear();
    },
  );

  it("invalidates every key in a scope", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);

    expect(spy).toHaveBeenCalledTimes(INVALIDATE_SCOPES.notices.length);
    expect(spy).toHaveBeenCalledWith({ queryKey: ["get", "/api/notices/inbox"] });
  });

  it("marks server-localized queries stale while preserving raw Scheduled Job names", async () => {
    const queryClient = new QueryClient();
    const localizedKeys = [
      ["get", "/api/webhooks/events"],
      ["get", "/api/permissions"],
      ["get", "/api/files", { params: { query: { keyword: "HT-42" } } }],
      ["get", "/api/files/{id}", { params: { path: { id: 7 } } }],
      ["get", "/api/dictionaries", { params: { query: { keyword: "search" } } }],
      ["get", "/api/monitor/jobs", { params: { query: { page: 3 } } }],
      ["get", "/api/monitor/jobs/handlers"],
      ["get", "/api/monitor/jobs/cron-preview", { params: { query: { expression: "* * * * *" } } }],
      ["get", "/api/monitor/cache/overview"],
    ];
    const jobOptionsKey = ["get", "/api/monitor/jobs/options"];
    const jobLogKey = ["get", "/api/monitor/job-logs"];
    const dictionaryLookup = [
      ...DICT_LOOKUP_QUERY_KEY,
      { params: { path: { code: "job_status" } } },
    ];
    for (const key of [...localizedKeys, jobOptionsKey, jobLogKey, dictionaryLookup]) {
      queryClient.setQueryData(key, "cached");
    }

    await invalidateLocalizedQueries(queryClient);

    for (const key of localizedKeys)
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(jobOptionsKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(jobLogKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(dictionaryLookup)?.isInvalidated).toBe(false);
    queryClient.clear();
  });

  it.each(["attachmentExamples", "files"] as const)(
    "refreshes file list, details and candidates after changes to %s",
    async (scope) => {
      const queryClient = new QueryClient();
      const key = ["get", "/api/files", { params: { query: { associationStatus: "unlinked" } } }];
      const detail = ["get", "/api/files/{id}", { params: { path: { id: 7 } } }];
      const candidates = [
        "get",
        "/api/attachment-examples/{field}/candidates",
        { params: { path: { field: "body" } } },
      ];
      queryClient.setQueryData(key, "cached");
      queryClient.setQueryData(detail, "cached");
      queryClient.setQueryData(candidates, "cached");
      await invalidateQueryScope(queryClient, INVALIDATE_SCOPES[scope]);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(candidates)?.isInvalidated).toBe(true);
      queryClient.clear();
    },
  );

  it("restarts an in-flight first fetch of localized Scheduled Jobs after a Locale change", async () => {
    const queryClient = new QueryClient();
    const original = Promise.withResolvers<string>();
    let locale = "zh-CN";
    const query = new QueryObserver(queryClient, {
      queryKey: ["get", "/api/monitor/jobs", { params: { query: { page: 1, pageSize: 100 } } }],
      queryFn: () =>
        locale === "zh-CN" ? original.promise : Promise.resolve("システムヘルスチェック"),
    });
    const unsubscribe = query.subscribe(() => {});
    try {
      expect(query.getCurrentResult().isFetching).toBe(true);
      locale = "ja-JP";
      await invalidateLocalizedQueries(queryClient);
      original.resolve("系统健康巡检");
      await original.promise;
      expect(query.getCurrentResult().data).toBe("システムヘルスチェック");
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});
