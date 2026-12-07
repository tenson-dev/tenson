import { DICT_CODES } from "@workspace/shared";

import { type ExcelColumnDef, formatExportDateTime } from "../excel";
import type { UserItemDto } from "./schema";

export const USER_EXPORT_SHEET_NAME = "用户列表" as const;

export const USER_EXPORT_DICT_CODES = [DICT_CODES.USER_STATUS] as const;

/**
 * Declarative ExcelJS column mapping for User exports (shared between synchronous streaming
 * exports and asynchronous BullMQ Export Jobs). Phones are always exported in masked form.
 */
export const USER_EXPORT_COLUMNS: readonly ExcelColumnDef<UserItemDto>[] = [
  {
    key: "username",
    header: "用户名",
    width: 18,
    value: (row) => row.username ?? "",
  },
  {
    key: "name",
    header: "姓名",
    width: 16,
    value: (row) => row.name,
  },
  {
    key: "email",
    header: "邮箱",
    width: 28,
    value: (row) => row.email,
  },
  {
    key: "phoneMasked",
    header: "手机号",
    width: 16,
    value: (row) => row.phoneMasked ?? "",
  },
  {
    key: "deptName",
    header: "所属部门",
    width: 20,
    value: (row) => row.deptName ?? "",
  },
  {
    key: "roleNames",
    header: "角色",
    width: 24,
    value: (row) => row.roleNames.join("、"),
  },
  {
    key: "status",
    header: "状态",
    width: 12,
    align: "center",
    dictCode: DICT_CODES.USER_STATUS,
    value: (row) => (row.banned ? "disabled" : "active"),
  },
  {
    key: "createdAt",
    header: "创建时间",
    width: 22,
    align: "center",
    value: (row) => formatExportDateTime(row.createdAt),
  },
];

export function buildUserExportFileName(now: Date = new Date()): string {
  const shanghaiMs = now.getTime() + 8 * 60 * 60 * 1000;
  const shifted = new Date(shanghaiMs);
  const stamp = [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0"),
    "_",
    String(shifted.getUTCHours()).padStart(2, "0"),
    String(shifted.getUTCMinutes()).padStart(2, "0"),
    String(shifted.getUTCSeconds()).padStart(2, "0"),
  ].join("");
  return `用户列表_${stamp}.xlsx`;
}
