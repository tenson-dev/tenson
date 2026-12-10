import {
  createActionsColumn,
  createSelectionColumn,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { describe, expect, it, vi } from "vitest";

import {
  clearTableViewPreferences,
  describeTableViewColumns,
  getTableViewPreferenceStorageKey,
  readTableViewPreferences,
  reconcileTableViewPreferences,
  saveTableViewPreferences,
  type TableViewPreferences,
} from "./table-view-preferences";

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
} satisfies TableViewPreferences;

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

describe("column sizing reconciliation", () => {
  it("clips to column bounds and discards stale, unresizable and invalid overrides", () => {
    const columns = describeTableViewColumns([
      { id: "name", minSize: 64, maxSize: 300 },
      { id: "status", minSize: 64, maxSize: 300 },
      { id: "address" },
      { id: "department" },
      { id: "username" },
      { id: "email" },
      createActionsColumn({ actions: [] }),
    ]);
    const stored = {
      ...preferences,
      columnSizing: {
        name: 1,
        status: 500,
        address: 10000,
        department: Number.POSITIVE_INFINITY,
        username: 0,
        email: -15,
        actions: 300,
        removedColumn: 160,
      },
    };

    expect(reconcileTableViewPreferences(stored, columns).columnSizing).toEqual({
      name: 64,
      status: 300,
      address: 2000,
    });
    expect(
      reconcileTableViewPreferences({ ...stored, columnSizing: {} }, columns).columnSizing,
    ).toEqual({});
  });

  it("does not retain overrides that resolve to the current default width", () => {
    const columns = describeTableViewColumns([
      { id: "name", size: 220 },
      { id: "department", minSize: 200 },
      { id: "email" },
    ]);
    const stored = { ...preferences, columnSizing: { name: 220, department: 100, email: 150 } };

    expect(reconcileTableViewPreferences(stored, columns).columnSizing).toEqual({});
  });
});

describe("column visibility reconciliation", () => {
  interface Row {
    name: string;
    profile: { email: string };
  }

  const columns: DataTableColumnDefList<Row> = [
    createSelectionColumn({ id: "choose" }),
    { accessorKey: "name", enableHiding: false },
    { columns: [{ accessorKey: "profile.email" }], header: "Profile" },
    createActionsColumn({ actions: [], enableHiding: true, id: "manage" }),
  ];

  it("preserves explicit tool visibility while dropping unknown and non-hideable column IDs", () => {
    const stored = {
      ...preferences,
      columnVisibility: {
        choose: false,
        manage: false,
        name: false,
        outdated: false,
        profile_email: false,
      },
    };
    expect(
      reconcileTableViewPreferences(stored, describeTableViewColumns(columns)).columnVisibility,
    ).toEqual({
      manage: false,
      profile_email: false,
    });
  });

  it("restores default visibility when only tools would remain visible", () => {
    const singleDataColumn: DataTableColumnDefList<Row> = [
      createSelectionColumn(),
      { accessorKey: "name" },
      createActionsColumn({ actions: [] }),
    ];
    expect(
      reconcileTableViewPreferences(preferences, describeTableViewColumns(singleDataColumn))
        .columnVisibility,
    ).toEqual({});
  });
});

describe("column order reconciliation", () => {
  type Row = { name: string; code: string; email: string; phone: string };
  const columns: DataTableColumnDefList<Row> = [
    createSelectionColumn({ id: "choose" }),
    { accessorKey: "name" },
    { accessorKey: "code", enableHiding: false },
    { accessorKey: "phone" },
    { accessorKey: "email" },
    createActionsColumn({ actions: [], enableHiding: true, id: "manage" }),
  ];
  const descriptors = describeTableViewColumns(columns);

  it("persists column order, removes unknown IDs, and appends new columns before the tail tools", () => {
    const storage = createMemoryStorage();
    const stored = {
      ...preferences,
      columnOrder: ["manage", "email", "retired", "email", "name", "code", "choose"],
    };
    saveTableViewPreferences(key, stored, storage);

    const restored = readTableViewPreferences(key, storage);
    expect(restored).toEqual(stored);
    expect(reconcileTableViewPreferences(restored!, descriptors).columnOrder).toEqual([
      "choose",
      "email",
      "code",
      "name",
      "phone",
      "manage",
    ]);

    clearTableViewPreferences(key, storage);
    expect(readTableViewPreferences(key, storage)).toBeNull();
  });

  it("uses declaration order when no custom business column order remains", () => {
    const stored = { ...preferences, columnOrder: ["manage", "retired", "choose"] };
    const defaultOrder = ["choose", "name", "code", "phone", "email", "manage"];
    expect(reconcileTableViewPreferences(stored, descriptors).columnOrder).toEqual(defaultOrder);
    expect(reconcileTableViewPreferences(preferences, descriptors).columnOrder).toEqual(
      defaultOrder,
    );
  });

  it("keeps the existing order when only density was changed before a column was added", () => {
    const storage = createMemoryStorage();
    const previousColumns = columns.filter(
      (column) => !("accessorKey" in column && column.accessorKey === "phone"),
    );
    const densityOnly: TableViewPreferences = {
      density: "compact",
      columnOrder: [],
      columnSizing: {},
      columnVisibility: {},
    };
    saveTableViewPreferences(
      key,
      reconcileTableViewPreferences(densityOnly, describeTableViewColumns(previousColumns)),
      storage,
    );

    const restored = readTableViewPreferences(key, storage);
    expect(restored?.columnOrder).toEqual(["choose", "name", "code", "email", "manage"]);
    expect(reconcileTableViewPreferences(restored!, descriptors).columnOrder).toEqual([
      "choose",
      "name",
      "code",
      "email",
      "phone",
      "manage",
    ]);
  });

  it("allows data columns with tool-like IDs to be hidden and moved", () => {
    const columnsWithToolLikeIds = describeTableViewColumns([
      { id: "actions" },
      { id: "select" },
      { id: "expand" },
      createActionsColumn({ actions: [], id: "manage" }),
    ]);
    const restored = reconcileTableViewPreferences(
      {
        ...preferences,
        columnOrder: ["expand", "actions"],
        columnVisibility: { actions: false, select: false },
      },
      columnsWithToolLikeIds,
    );

    expect(restored.columnOrder).toEqual(["expand", "actions", "select", "manage"]);
    expect(restored.columnVisibility).toEqual({ actions: false, select: false });
  });
});
