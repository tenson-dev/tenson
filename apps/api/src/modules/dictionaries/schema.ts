import { z } from "@hono/zod-openapi";
import {
  createDictCodeSchema,
  dictNameFieldSchema,
  dictItemTextFields,
  dictTranslationFields,
  DICT_TAG_VARIANT_VALUES,
  DICT_ITEM_SORT_ORDER_MAX,
  validationMessage,
} from "@workspace/shared";

import { paginationQueryFields, sortOrderSchema } from "../../lib/list-query";

const dictStatusSchema = z.enum(["active", "disabled"]);
const dictTagVariantSchema = z.enum(DICT_TAG_VARIANT_VALUES);
const dictTranslationsSchema = z
  .strictObject(dictTranslationFields)
  .partial()
  .openapi("DictionaryTranslations");

export const dictTypeItemSchema = z
  .object({
    id: z.number().int(),
    code: z.string(),
    name: z.string(),
    translations: dictTranslationsSchema,
    status: dictStatusSchema,
    remark: z.string().nullable(),
    itemCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("DictTypeItem");

export const dictDataItemSchema = z
  .object({
    id: z.number().int(),
    dictTypeId: z.number().int(),
    label: z.string(),
    translations: dictTranslationsSchema,
    value: z.string(),
    tagVariant: dictTagVariantSchema,
    sortOrder: z.number().int(),
    isDefault: z.boolean(),
    status: dictStatusSchema,
    remark: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("DictDataItem");

export const dictPublicItemSchema = z
  .object({
    label: z.string(),
    labels: z.object({
      "zh-CN": z.string(),
      "en-US": z.string(),
      "ja-JP": z.string(),
    }),
    value: z.string(),
    tagVariant: dictTagVariantSchema,
    sortOrder: z.number().int(),
    isDefault: z.boolean(),
  })
  .openapi("DictPublicItem");

export const dictPublicLookupResponseSchema = z
  .object({
    code: z.string(),
    items: z.array(dictPublicItemSchema),
  })
  .openapi("DictPublicLookupResponse");

export const listDictTypesQuerySchema = z.object({
  ...paginationQueryFields(),
  keyword: z.string().optional(),
  status: dictStatusSchema.optional(),
  sortBy: z.enum(["id", "code", "name", "createdAt"]).default("id"),
  sortOrder: sortOrderSchema.default("asc"),
});

export const listDictTypesResponseSchema = z
  .object({
    items: z.array(dictTypeItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListDictTypesResponse");

export const listDictItemsResponseSchema = z
  .object({
    items: z.array(dictDataItemSchema),
  })
  .openapi("ListDictItemsResponse");

const dictDescriptionFields = {
  status: dictStatusSchema,
  translations: dictTranslationsSchema.optional(),
  remark: z
    .string()
    .trim()
    .max(500, validationMessage("validation.remarkMax"))
    .nullable()
    .optional(),
};

const dictTypeWriteSchema = z.object({
  name: dictNameFieldSchema,
  ...dictDescriptionFields,
});

export const createDictTypeBodySchema = z
  .object({
    code: createDictCodeSchema("validation.dictionaryCodeFormat"),
    ...dictTypeWriteSchema.shape,
    status: dictStatusSchema.default("active"),
  })
  .openapi("CreateDictTypeRequest");

export const updateDictTypeBodySchema = dictTypeWriteSchema
  .partial()
  .openapi("UpdateDictTypeRequest");

const dictItemWriteSchema = z.object({
  ...dictItemTextFields,
  tagVariant: dictTagVariantSchema,
  sortOrder: z.number().int().min(0).max(DICT_ITEM_SORT_ORDER_MAX),
  isDefault: z.boolean(),
  ...dictDescriptionFields,
});

// PATCH 省略字段时要保留现值，默认值只属于创建请求。
export const createDictItemBodySchema = dictItemWriteSchema
  .extend({
    tagVariant: dictTagVariantSchema.default("default"),
    sortOrder: dictItemWriteSchema.shape.sortOrder.default(0),
    isDefault: dictItemWriteSchema.shape.isDefault.default(false),
    status: dictStatusSchema.default("active"),
  })
  .openapi("CreateDictItemRequest");

export const updateDictItemBodySchema = dictItemWriteSchema
  .partial()
  .openapi("UpdateDictItemRequest");

export const dictTypeIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const dictCodeParamSchema = z.object({
  code: z.string().trim().min(1).max(64),
});

export const dictItemsTypeIdParamSchema = z.object({
  typeId: z.coerce.number().int().positive(),
});

export const dictItemIdParamSchema = z.object({
  typeId: z.coerce.number().int().positive(),
  itemId: z.coerce.number().int().positive(),
});

export const deleteDictEntityResponseSchema = z
  .object({
    deleted: z.literal(true),
    id: z.number().int(),
  })
  .openapi("DeleteDictEntityResponse");

export const refreshCacheResponseSchema = z
  .object({
    clearedKeys: z.number().int(),
  })
  .openapi("RefreshCacheResponse");

export type DictTranslations = z.infer<typeof dictTranslationsSchema>;
export type DictTypeItemDto = z.infer<typeof dictTypeItemSchema>;
export type DictDataItemDto = z.infer<typeof dictDataItemSchema>;
export type DictPublicItemDto = z.infer<typeof dictPublicItemSchema>;
