import { type Locale, SUPPORTED_LOCALES } from "@tenson/shared/i18n";

import type { FieldDescriptor } from "./field-parser";

export type LocalizedLabels = Readonly<Record<Locale, string>>;

export const KNOWN_GROUP_LABELS: Readonly<Record<string, LocalizedLabels>> = {
  system: { "zh-CN": "系统管理", "en-US": "System administration", "ja-JP": "システム管理" },
  log: { "zh-CN": "日志管理", "en-US": "Logs", "ja-JP": "ログ管理" },
  monitor: { "zh-CN": "系统监控", "en-US": "System monitoring", "ja-JP": "システム監視" },
  biz: { "zh-CN": "业务管理", "en-US": "Operations", "ja-JP": "業務管理" },
};

const FIELD_LABELS: Readonly<Record<string, LocalizedLabels>> = {
  name: { "zh-CN": "名称", "en-US": "Name", "ja-JP": "名前" },
  status: { "zh-CN": "状态", "en-US": "Status", "ja-JP": "ステータス" },
  remark: { "zh-CN": "备注", "en-US": "Remarks", "ja-JP": "備考" },
  attachments: { "zh-CN": "附件", "en-US": "Attachments", "ja-JP": "添付ファイル" },
  body: { "zh-CN": "正文附件", "en-US": "Main documents", "ja-JP": "本文資料" },
  supplements: { "zh-CN": "补充附件", "en-US": "Supplementary documents", "ja-JP": "補足資料" },
};

export function requireLabels(values: readonly unknown[], field: string): LocalizedLabels {
  const [zh, en, ja] = values.map((value) => (typeof value === "string" ? value.trim() : ""));
  if (!zh || !en || !ja) throw new Error(`${field} requires zh-CN, en-US, and ja-JP labels`);
  return { "zh-CN": zh, "en-US": en, "ja-JP": ja };
}

export function readFieldLabels(
  input: string | undefined,
  fields: readonly Pick<FieldDescriptor, "name" | "label">[],
) {
  const overrides: unknown = input ? JSON.parse(input) : {};
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new Error("fieldLabels must be a JSON object keyed by field name");
  }
  const entries = new Map<string, LocalizedLabels>();
  for (const [name, labels] of Object.entries(overrides)) {
    if (!fields.some((field) => field.name === name)) {
      throw new Error(`Unknown field in fieldLabels: ${name}`);
    }
    const source: unknown = labels;
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new Error(`fieldLabels.${name} must contain the three Locale labels`);
    }
    const byLocale = source as Record<string, unknown>;
    entries.set(
      name,
      requireLabels(
        SUPPORTED_LOCALES.map((locale) => byLocale[locale]),
        name,
      ),
    );
  }
  for (const { name, label } of fields) {
    if (entries.has(name)) continue;
    if (label !== name) {
      entries.set(name, { "zh-CN": label, "en-US": label, "ja-JP": label });
      continue;
    }
    entries.set(
      name,
      Object.hasOwn(FIELD_LABELS, name)
        ? FIELD_LABELS[name]!
        : { "zh-CN": name, "en-US": name, "ja-JP": name },
    );
  }
  return entries;
}

export function buildModuleLabels(locale: Locale, labels: LocalizedLabels) {
  const title = labels[locale];
  const messages = {
    "zh-CN": {
      manage: `${title}管理`,
      create: `新增${title}`,
      edit: `编辑${title}`,
      remove: `删除${title}`,
      queryFailed: `加载${title}列表失败，请稍后重试。`,
      search: `搜索${title}`,
      searchPlaceholder: `搜索${title}…`,
      createFailed: `新增${title}失败`,
      created: `${title}创建成功`,
      updateFailed: `更新${title}失败`,
      updated: `${title}已更新`,
      deleteFailed: `删除${title}失败`,
      deleted: `已删除${title}`,
      deleteDescription: `确认删除${title}「#{id}」吗？删除后将无法恢复。`,
      confirmDelete: "确认删除",
      save: "保存",
      actions: "操作",
      sortBy: "按{field}排序",
      department: "所属部门",
      unassigned: "未分配",
      createdAt: "创建时间",
      updatedAt: "最近更新",
      createdBy: "创建人：{name}",
      enable: "启用",
      yes: "是",
      no: "否",
      choose: "请选择",
      enter: "请输入",
    },
    "en-US": {
      manage: title,
      create: `Add ${title}`,
      edit: `Edit ${title}`,
      remove: `Delete ${title}`,
      queryFailed: "Could not load the list. Try again shortly.",
      search: `Search ${title}`,
      searchPlaceholder: `Search ${title}…`,
      createFailed: "Could not create the record.",
      created: "Record created.",
      updateFailed: "Could not update the record.",
      updated: "Record updated.",
      deleteFailed: "Could not delete the record.",
      deleted: "Record deleted.",
      deleteDescription: "Permanently delete record #{id}?",
      confirmDelete: "Confirm deletion",
      save: "Save",
      actions: "Actions",
      sortBy: "Sort by {field}",
      department: "Department",
      unassigned: "Unassigned",
      createdAt: "Created at",
      updatedAt: "Updated at",
      createdBy: "Created by {name}",
      enable: "Enabled",
      yes: "Yes",
      no: "No",
      choose: "Select an option",
      enter: "Enter a value",
    },
    "ja-JP": {
      manage: `${title}管理`,
      create: `${title}を追加`,
      edit: `${title}を編集`,
      remove: `${title}を削除`,
      queryFailed: "一覧を読み込めませんでした。しばらくしてから再試行してください。",
      search: `${title}を検索`,
      searchPlaceholder: `${title}を検索…`,
      createFailed: "レコードを作成できませんでした。",
      created: "レコードを作成しました。",
      updateFailed: "レコードを更新できませんでした。",
      updated: "レコードを更新しました。",
      deleteFailed: "レコードを削除できませんでした。",
      deleted: "レコードを削除しました。",
      deleteDescription: "レコード #{id} を削除しますか？削除後は復元できません。",
      confirmDelete: "削除を確定",
      save: "保存",
      actions: "操作",
      sortBy: "{field}で並べ替え",
      department: "所属部門",
      unassigned: "未割り当て",
      createdAt: "作成日時",
      updatedAt: "更新日時",
      createdBy: "作成者：{name}",
      enable: "有効",
      yes: "はい",
      no: "いいえ",
      choose: "選択してください",
      enter: "入力してください",
    },
  };
  return messages[locale];
}

const ENUM_OPTION_LABELS: Readonly<Record<string, LocalizedLabels>> = {
  active: { "zh-CN": "启用", "en-US": "Active", "ja-JP": "有効" },
  enabled: { "zh-CN": "启用", "en-US": "Enabled", "ja-JP": "有効" },
  disabled: { "zh-CN": "停用", "en-US": "Disabled", "ja-JP": "無効" },
  inactive: { "zh-CN": "停用", "en-US": "Inactive", "ja-JP": "無効" },
  draft: { "zh-CN": "草稿", "en-US": "Draft", "ja-JP": "下書き" },
  published: { "zh-CN": "已发布", "en-US": "Published", "ja-JP": "公開済み" },
  archived: { "zh-CN": "已归档", "en-US": "Archived", "ja-JP": "アーカイブ済み" },
  pending: { "zh-CN": "待处理", "en-US": "Pending", "ja-JP": "保留中" },
  completed: { "zh-CN": "已完成", "en-US": "Completed", "ja-JP": "完了" },
  cancelled: { "zh-CN": "已取消", "en-US": "Cancelled", "ja-JP": "キャンセル" },
  low: { "zh-CN": "低", "en-US": "Low", "ja-JP": "低" },
  medium: { "zh-CN": "中", "en-US": "Medium", "ja-JP": "中" },
  high: { "zh-CN": "高", "en-US": "High", "ja-JP": "高" },
};

function resolveEnumOptionLabel(value: string, locale: Locale): string {
  const known = ENUM_OPTION_LABELS[value.toLowerCase()];
  if (known) return known[locale];
  return value;
}

export function buildModuleMessages(
  locale: Locale,
  labels: LocalizedLabels,
  fieldLabels: ReadonlyMap<string, LocalizedLabels>,
  fields: readonly FieldDescriptor[] = [],
) {
  const enumFields = fields.filter((field) => field.kind === "enum");
  return {
    ...buildModuleLabels(locale, labels),
    fields: Object.fromEntries(
      Array.from(fieldLabels, ([name, translations]) => [name, translations[locale]]),
    ),
    ...(enumFields.length > 0
      ? {
          options: Object.fromEntries(
            enumFields.map((field) => [
              field.name,
              Object.fromEntries(
                field.enumValues.map((value) => [value, resolveEnumOptionLabel(value, locale)]),
              ),
            ]),
          ),
        }
      : {}),
  };
}
