export const TRANSLATABLE_FIELDS = {
  dict_type: ["name"],
  dict_item: ["label"],
} as const;

export type EntityType = keyof typeof TRANSLATABLE_FIELDS;
export type EntityField<Type extends EntityType = EntityType> =
  (typeof TRANSLATABLE_FIELDS)[Type][number];
