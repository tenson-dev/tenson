import type { DataTableViewState } from "@tenson/ui/blocks/data-table";
import { describe, expect, it, vi } from "vitest";

import {
  clearTableViewPreferences,
  getTableViewPreferenceStorageKey,
  readTableViewPreferences,
  saveTableViewPreferences,
} from "@/lib/table/table-view-preferences";

function createMemoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}

const session = { userId: "user:1", impersonatedBy: null };
const key = getTableViewPreferenceStorageKey("/system/users", session)!;
const preferences = {
  columnOrder: [],
  columnSizing: { name: 240 },
  columnVisibility: { name: false },
  density: "compact",
} satisfies DataTableViewState;

describe("table view preference storage", () => {
  it("remembers a view for the same User and table and clears it on reset", () => {
    const storage = createMemoryStorage();
    saveTableViewPreferences(key, preferences, storage);

    expect(JSON.parse(storage.getItem(key)!)).toEqual({ version: 1, ...preferences });
    expect(readTableViewPreferences(key, storage)).toEqual(preferences);
    expect(
      readTableViewPreferences(getTableViewPreferenceStorageKey("/audit", session), storage),
    ).toBeNull();
    expect(
      readTableViewPreferences(
        getTableViewPreferenceStorageKey("/system/users", { ...session, userId: "user:2" }),
        storage,
      ),
    ).toBeNull();
    expect(
      readTableViewPreferences(getTableViewPreferenceStorageKey("/system/users"), storage),
    ).toBeNull();

    clearTableViewPreferences(key, storage);
    expect(storage.length).toBe(0);
  });

  it("keeps anonymous storage independent of any User ID", () => {
    expect(getTableViewPreferenceStorageKey("users")).not.toBe(
      getTableViewPreferenceStorageKey("users", { ...session, userId: "anonymous" }),
    );
    expect(getTableViewPreferenceStorageKey("one:two", session)).not.toBe(
      getTableViewPreferenceStorageKey("two", { ...session, userId: "user:1:one" }),
    );
  });

  it("performs no storage calls during Impersonation or when explicitly disabled", () => {
    const storage = createMemoryStorage();
    saveTableViewPreferences(key, preferences, storage);
    const get = vi.spyOn(storage, "getItem");
    const save = vi.spyOn(storage, "setItem");
    const clear = vi.spyOn(storage, "removeItem");
    const memoryOnlyScopes = [
      getTableViewPreferenceStorageKey("/system/users", { ...session, impersonatedBy: "actor" }),
      getTableViewPreferenceStorageKey("/system/users", session, false),
    ];

    for (const transientKey of memoryOnlyScopes) {
      expect(readTableViewPreferences(transientKey, storage)).toBeNull();
      saveTableViewPreferences(transientKey, { ...preferences, density: "comfortable" }, storage);
      clearTableViewPreferences(transientKey, storage);
    }

    expect(get).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(readTableViewPreferences(key, storage)).toEqual(preferences);
  });

  it.each([
    "{",
    "null",
    '{"version":2,"density":"default","columnVisibility":{},"columnOrder":[],"columnSizing":{}}',
    '{"version":1,"density":"small","columnVisibility":{},"columnOrder":[],"columnSizing":{}}',
    '{"version":1,"density":"default","columnVisibility":{"name":0},"columnOrder":[],"columnSizing":{}}',
    '{"version":1,"density":"default","columnVisibility":[],"columnOrder":[],"columnSizing":{}}',
    '{"version":1,"density":"default","columnVisibility":{},"columnOrder":{},"columnSizing":{}}',
    '{"version":1,"density":"default","columnVisibility":{},"columnOrder":[3],"columnSizing":{}}',
    '{"version":1,"density":"default","columnVisibility":{},"columnOrder":[],"columnSizing":[]}',
    '{"version":1,"density":"default","columnVisibility":{},"columnOrder":[],"columnSizing":{},"pageIndex":2}',
  ])("ignores invalid cache data %s", (raw) => {
    const storage = createMemoryStorage();
    storage.setItem(key, raw);

    expect(readTableViewPreferences(key, storage)).toBeNull();
  });

  it("preserves valid widths while dropping invalid sizes from a saved view", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      key,
      '{"version":1,"density":"compact","columnVisibility":{"name":false},"columnOrder":[],"columnSizing":{"name":240,"overflow":1e309,"negative":-5,"zero":0,"text":"320","null":null}}',
    );
    expect(readTableViewPreferences(key, storage)).toEqual(preferences);
  });

  it("treats storage API errors as a memory-only view", () => {
    const blocked = () => {
      throw new DOMException("Storage unavailable", "SecurityError");
    };
    const storage = { getItem: blocked, removeItem: blocked, setItem: blocked };
    expect(readTableViewPreferences(key, storage)).toBeNull();
    expect(() => saveTableViewPreferences(key, preferences, storage)).not.toThrow();
    expect(() => clearTableViewPreferences(key, storage)).not.toThrow();

    vi.stubGlobal("window", Object.defineProperty({}, "localStorage", { get: blocked }));
    try {
      expect(readTableViewPreferences(key)).toBeNull();
      expect(() => saveTableViewPreferences(key, preferences)).not.toThrow();
      expect(() => clearTableViewPreferences(key)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
