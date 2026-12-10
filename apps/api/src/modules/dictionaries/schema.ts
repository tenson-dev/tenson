import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
import { DICT_TAG_VARIANT_VALUES } from "@workspace/shared";

export const dictTypeItemSchema = z
  .object({
    id: z.number().int(),
    code: z.string(),
    name: z.string(),
    status: z.enum(["active", "disabled"]),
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
    value: z.string(),
    tagVariant: z.enum(DICT_TAG_VARIANT_VALUES),
    sortOrder: z.number().int(),
    isDefault: z.boolean(),
    status: z.enum(["active", "disabled"]),
    remark: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("DictDataItem");

export const dictPublicItemSchema = z
  .object({
    label: z.string(),
    value: z.string(),
    tagVariant: z.enum(DICT_TAG_VARIANT_VALUES),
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
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
  status: z.enum(["active", "disabled"]).optional(),
  sortBy: z.enum(["id", "code", "name", "createdAt"]).default("id"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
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

export const createDictTypeBodySchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2, validationMessage("validation.dictionaryCodeRange"))
      .max(64, validationMessage("validation.dictionaryCodeRange"))
      .regex(/^[a-z][a-z0-9_]*$/, validationMessage("validation.dictionaryCodeFormat")),
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryNameRequired"))
      .max(100, validationMessage("validation.dictionaryNameMax")),
    status: z.enum(["active", "disabled"]).default("active"),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
  .openapi("CreateDictTypeRequest");

export const updateDictTypeBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryNameRequired"))
      .max(100, validationMessage("validation.dictionaryNameMax"))
      .optional(),
    status: z.enum(["active", "disabled"]).optional(),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
  .openapi("UpdateDictTypeRequest");

export const createDictItemBodySchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryLabelRequired"))
      .max(100, validationMessage("validation.dictionaryLabelMax")),
    value: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryValueRequired"))
      .max(100, validationMessage("validation.dictionaryValueMax")),
    tagVariant: z.enum(DICT_TAG_VARIANT_VALUES).default("default"),
    sortOrder: z.number().int().min(0).max(999999).default(0),
    isDefault: z.boolean().default(false),
    status: z.enum(["active", "disabled"]).default("active"),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
  .openapi("CreateDictItemRequest");

export const updateDictItemBodySchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryLabelRequired"))
      .max(100, validationMessage("validation.dictionaryLabelMax"))
      .optional(),
    value: z
      .string()
      .trim()
      .min(1, validationMessage("validation.dictionaryValueRequired"))
      .max(100, validationMessage("validation.dictionaryValueMax"))
      .optional(),
    tagVariant: z.enum(DICT_TAG_VARIANT_VALUES).optional(),
    sortOrder: z.number().int().min(0).max(999999).optional(),
    isDefault: z.boolean().optional(),
    status: z.enum(["active", "disabled"]).optional(),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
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

export type DictTypeItemDto = z.infer<typeof dictTypeItemSchema>;
export type DictDataItemDto = z.infer<typeof dictDataItemSchema>;
export type DictPublicItemDto = z.infer<typeof dictPublicItemSchema>;
