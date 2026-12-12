import { DomainError } from "../../lib/errors";
import type { ImportColumn } from "./service";

export type ImportTarget<Key extends string> = {
  readonly id: number | string;
  readonly version: number | bigint | string;
  readonly inScope: boolean;
} & Partial<Record<Key, unknown>>;

type ImportMatch<Key extends string, Target> =
  | { kind: "create" }
  | { kind: "matched"; target: Target }
  | { kind: "missing" | "conflict"; key: Key };

export function createImportMatcher<Key extends string, Target extends ImportTarget<Key>>(
  columns: readonly ImportColumn<Key>[],
  keys: readonly [Key, ...Key[]],
  targets: readonly Target[],
) {
  const indexes = new Map<Key, (raw: string) => Target | null | undefined>();
  for (const { key, unique } of columns) {
    if (!unique) continue;
    const index = new Map<string, Target | null>();
    for (const target of targets) {
      const value = unique.normalize(String(target[key] ?? ""));
      // A hidden or ambiguous hit must stay distinguishable from a genuinely unused value.
      if (value) index.set(value, index.has(value) || !target.inScope ? null : target);
    }
    indexes.set(key, (raw) => index.get(unique.normalize(raw)));
  }
  for (const key of keys) {
    if (!indexes.has(key)) throw new Error(`Import match key "${key}" must be unique`);
  }

  return (cells: Readonly<Record<string, string>>): ImportMatch<Key, Target> => {
    const first = keys[0];
    const target = indexes.get(first)!(cells[first] ?? "");
    for (const key of keys) {
      if (!cells[key]?.trim()) return { kind: "missing", key };
      const hit = indexes.get(key)!(cells[key] ?? "");
      if (hit === null || hit?.id !== target?.id) return { kind: "conflict", key };
    }
    for (const [key, lookup] of indexes) {
      if (keys.includes(key) || !cells[key]) continue;
      const hit = lookup(cells[key]);
      if (hit === null || (hit && hit.id !== target?.id)) return { kind: "conflict", key };
    }
    return target ? { kind: "matched", target } : { kind: "create" };
  };
}

export type MatchedImportRow<Key extends string, Target extends ImportTarget<Key>> = {
  readonly target: Target;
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
): MatchedImportRow<Key, Target> | undefined {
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
  keys: readonly Key[],
  matches: readonly MatchedImportRow<Key, Target>[],
  locked: readonly Target[],
) {
  const byId = new Map(locked.map((target) => [target.id, target]));
  for (const { target, kind, values } of matches) {
    const current = byId.get(target.id);
    if (
      !current?.inScope ||
      keys.some((key) => current[key] !== target[key]) ||
      (kind === "update" && current.version !== target.version) ||
      (kind === "unchanged" && hasChanges(current, values))
    ) {
      throw DomainError.conflict("errors.importConflict");
    }
  }
}
