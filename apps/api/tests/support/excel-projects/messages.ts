import type { Locale } from "@workspace/shared/i18n";
import { createTranslator } from "use-intl/core";

import { projectNames } from "../../../../../tests/support/project-exports";

const zh = {
  reference: "外部编号",
  source: "来源",
  priority: "优先级",
  enabled: "启用",
  invalidValue: "填写的值无效。",
  outsideScope: "所属部门超出操作范围。",
  title: "项目导入",
  projects: projectNames["zh-CN"],
  template: "项目导入模板",
  report: "项目导入错误报告",
  code: "项目编码",
  name: "项目名称",
  remark: "备注",
  codeGuide: "每行必填。去除首尾空白后，按编码唯一匹配。",
  nameGuide: "新增时必填，最长 100 个字符。",
  remarkGuide: "选填。",
  exampleName: "研发平台",
  exampleRemark: "内部项目",
  error: "遇到重复报错（默认）",
  errorGuide: "请填写编码和名称，若编码已存在则整批不写入。",
  skip: "跳过已有记录",
  skipGuide: "已有记录只需编码，新增时请填写名称。",
  update: "更新已有记录",
  updateGuide: "已有记录只需编码。只修改有值的名称或备注，空白保留原值。新增时请填写名称。",
  invalidName: "请填写 1 到 100 个字符的项目名称。",
  repeated: "与第 {row} 行重复。",
};
const en: typeof zh = {
  reference: "Reference",
  source: "Source",
  priority: "Priority",
  enabled: "Enabled",
  invalidValue: "Invalid value.",
  outsideScope: "The department is outside your scope.",
  title: "Project import",
  projects: projectNames["en-US"],
  template: "Project import template",
  report: "Project import errors",
  code: "Project code",
  name: "Project name",
  remark: "Remarks",
  codeGuide: "Required on every row. Codes match uniquely after trimming.",
  nameGuide: "Required for new projects. Up to 100 characters.",
  remarkGuide: "Optional.",
  exampleName: "Development platform",
  exampleRemark: "Internal project",
  error: "Reject duplicates (default)",
  errorGuide: "Enter a code and name. An existing code rejects the entire batch.",
  skip: "Skip existing records",
  skipGuide: "Only the code is required for existing projects. New ones also require a name.",
  update: "Update existing records",
  updateGuide:
    "Only the code is required for existing projects. Fill in names or remarks to change them. Blanks keep existing values. New projects require a name.",
  invalidName: "Enter a project name of 1 to 100 characters.",
  repeated: "Duplicate of row {row}.",
};
const ja: typeof zh = {
  reference: "外部番号",
  source: "ソース",
  priority: "優先度",
  enabled: "有効",
  invalidValue: "無効な値です。",
  outsideScope: "所属部門が操作範囲外です。",
  title: "プロジェクトのインポート",
  projects: projectNames["ja-JP"],
  template: "プロジェクトのインポート用テンプレート",
  report: "プロジェクトのインポートエラー",
  code: "プロジェクトコード",
  name: "プロジェクト名",
  remark: "備考",
  codeGuide: "全行で必須です。前後の空白を除いたコードで一意に照合します。",
  nameGuide: "新規作成時は必須です。100 文字以内で入力してください。",
  remarkGuide: "任意です。",
  exampleName: "開発プラットフォーム",
  exampleRemark: "社内プロジェクト",
  error: "重複時はエラー（既定）",
  errorGuide: "コードと名前を入力してください。コードが既に存在する場合、全件を取り消します。",
  skip: "既存データをスキップ",
  skipGuide: "既存の場合はコードのみ、新規の場合は名前も必要です。",
  update: "既存データを更新",
  updateGuide:
    "既存の場合はコードのみ必須です。名前と備考は入力した項目だけを更新します。空欄は変更しません。新規の場合は名前も必要です。",
  invalidName: "プロジェクト名は 1〜100 文字で入力してください。",
  repeated: "{row} 行目と重複しています。",
};

const messages = { "zh-CN": zh, "en-US": en, "ja-JP": ja };

export function projectTranslator(locale: Locale) {
  return createTranslator({ locale, messages: messages[locale] });
}
