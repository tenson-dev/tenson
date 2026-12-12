import { DomainError } from "../../lib/errors";
import type { ImportColumn } from "./service";

export type ImportTarget<Key extends string> = {
  readonly id: number | string;
  readonly version: number | bigint | string;
  readonly inScope: boolean;
} & Partial<Record<Key, unknown>>;

type ImportMatch<Key extends string, Target> =
  | { kind: "create" }
  | { kind: "matched"; target: Target; unique: ReadonlyMap<Key, string> }
  | { kind: "missing" | "conflict"; key: Key };

function indexImportTargets<Key extends string, Target extends ImportTarget<Key>>(
  columns: readonly ImportColumn<Key>[],
  keys: readonly [Key, ...Key[]],
  targets: readonly Target[],
) {
  const indexes = new Map<Key, Map<string, Target | null>>();
  for (const { key, unique } of columns) {
    if (!unique) continue;
    const index = new Map<string, Target | null>();
    for (const target of targets) {
      const value = unique.normalize(String(target[key] ?? ""));
      // A hidden or ambiguous hit must stay distinguishable from a genuinely unused value.
      if (value) index.set(value, index.has(value) || !target.inScope ? null : target);
    }
    indexes.set(key, index);
  }
  for (const key of keys) {
    if (!indexes.has(key)) throw new Error(`Import match key "${key}" must be unique`);
  }

  return (unique: ReadonlyMap<Key, string>): ImportMatch<Key, Target> => {
    const target = indexes.get(keys[0])!.get(unique.get(keys[0]) ?? "");
    for (const key of keys) {
      const value = unique.get(key);
      if (!value) return { kind: "missing", key };
      const hit = indexes.get(key)!.get(value);
      if (hit === null || hit?.id !== target?.id) return { kind: "conflict", key };
    }
    for (const [key, value] of unique) {
      if (keys.includes(key)) continue;
      const hit = indexes.get(key)!.get(value);
      if (hit === null || (hit && hit.id !== target?.id)) return { kind: "conflict", key };
    }
    return target ? { kind: "matched", target, unique } : { kind: "create" };
  };
}

export function createImportMatcher<Key extends string, Target extends ImportTarget<Key>>(
  columns: readonly ImportColumn<Key>[],
  keys: readonly [Key, ...Key[]],
  targets: readonly Target[],
) {
  const match = indexImportTargets(columns, keys, targets);
  return (cells: Readonly<Record<string, string>>) => {
    const values = new Map<Key, string>();
    for (const { key, unique } of columns) {
      const value = unique?.normalize(cells[key] ?? "");
      if (value) values.set(key, value);
    }
    return match(values);
  };
}

export type MatchedImportRow<Key extends string, Target extends ImportTarget<Key>> = {
  readonly target: Target;
  readonly unique: ReadonlyMap<Key, string>;
  readonly kind: "update" | "unchanged" | "skip";
  readonly values: Partial<Pick<Target, Key>>;
};

function hasChanges<Key extends string, Target extends ImportTarget<Key>>(
  target: Target,
  values: Partial<Pick<Target, Key>>,
) {
  return (Object.keys(values) as Key[]).some((key) => !Object.is(target[key], values[key]));
}

export function prepareImportUpdate<Key extends string, Target extends ImportTarget<Key>>(
  target: Target,
  fields: readonly Key[],
  cells: Readonly<Record<string, string>>,
  validate: (input: Partial<Record<Key, string>>) => Partial<Pick<Target, Key>> | undefined,
): Omit<MatchedImportRow<Key, Target>, "unique"> | undefined {
  const input: Partial<Record<Key, string>> = {};
  for (const key of fields) {
    const value = cells[key]?.trim();
    if (value) input[key] = value;
  }
  const parsed = validate(input);
  if (!parsed) return;
  const values: Partial<Pick<Target, Key>> = {};
  for (const key of fields) {
    if (input[key] !== undefined && parsed[key] !== undefined) values[key] = parsed[key];
  }
  return { target, values, kind: hasChanges(target, values) ? "update" : "unchanged" };
}

// The module holds these rows locked until every batch has been written. Never reclassify a
// preflight decision at commit: only a real update depends on the entire record version.
export function verifyImportMatches<Key extends string, Target extends ImportTarget<Key>>(
  columns: readonly ImportColumn<Key>[],
  keys: readonly [Key, ...Key[]],
  matches: readonly MatchedImportRow<Key, Target>[],
  locked: readonly Target[],
) {
  const match = indexImportTargets(columns, keys, locked);
  for (const { target, kind, values, unique } of matches) {
    const current = match(unique);
    if (
      current.kind !== "matched" ||
      current.target.id !== target.id ||
      (kind === "update" && current.target.version !== target.version) ||
      (kind === "unchanged" && hasChanges(current.target, values))
    )
      throw DomainError.conflict("errors.importConflict");
  }
}
