import { hasPermissions, PERMISSIONS, type PermissionCode } from "@tenson/shared";

import type { AuthzMe } from "../../../lib/auth/authz";

export type AgentSuggestionKey =
  | "departments"
  | "auditLogs"
  | "roles"
  | "scheduledJobs"
  | "failedJobLogs"
  | "loginLogs"
  | "notices"
  | "noticeDraft"
  | "systemSettings"
  | "users"
  | "userStatus"
  | "generalSummarize"
  | "generalDraft"
  | "generalPlan";

interface ToolSuggestionRule {
  key: Exclude<AgentSuggestionKey, "generalSummarize" | "generalDraft" | "generalPlan">;
  permission: PermissionCode;
  pageKeyHints: readonly string[];
}

const TOOL_SUGGESTION_RULES: readonly ToolSuggestionRule[] = [
  {
    key: "departments",
    permission: PERMISSIONS.SYSTEM_DEPT_LIST,
    pageKeyHints: ["dept", "department"],
  },
  {
    key: "auditLogs",
    permission: PERMISSIONS.LOG_AUDIT_LIST,
    pageKeyHints: ["audit"],
  },
  {
    key: "roles",
    permission: PERMISSIONS.SYSTEM_ROLE_LIST,
    pageKeyHints: ["role"],
  },
  {
    key: "scheduledJobs",
    permission: PERMISSIONS.MONITOR_JOB_LIST,
    pageKeyHints: ["job"],
  },
  {
    key: "failedJobLogs",
    permission: PERMISSIONS.MONITOR_JOB_LOG_LIST,
    pageKeyHints: ["job-log", "job_log", "joblog"],
  },
  {
    key: "loginLogs",
    permission: PERMISSIONS.LOG_LOGIN_LIST,
    pageKeyHints: ["login"],
  },
  {
    key: "notices",
    permission: PERMISSIONS.SYSTEM_NOTICE_LIST,
    pageKeyHints: ["notice"],
  },
  {
    key: "systemSettings",
    permission: PERMISSIONS.SYSTEM_SETTING_READ,
    pageKeyHints: ["setting", "config"],
  },
  {
    key: "users",
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    pageKeyHints: ["user"],
  },
  {
    key: "userStatus",
    permission: PERMISSIONS.SYSTEM_USER_UPDATE,
    pageKeyHints: ["user"],
  },
  {
    key: "noticeDraft",
    permission: PERMISSIONS.SYSTEM_NOTICE_CREATE,
    pageKeyHints: ["notice"],
  },
];

const GENERIC_SUGGESTION_KEYS: readonly AgentSuggestionKey[] = [
  "generalSummarize",
  "generalDraft",
  "generalPlan",
];

const MIN_SUGGESTIONS = 2;
const MAX_SUGGESTIONS = 4;

/**
 * Selects 2-4 empty-state starter suggestion keys strictly derived from the acting User's
 * Authorization Snapshot. Users without system tool permissions receive only generic safe prompts.
 */
export function selectAgentSuggestionKeys(
  authz: Pick<AuthzMe, "permissions" | "isSuperAdmin"> | null,
  pageKey?: string,
): AgentSuggestionKey[] {
  if (!authz) {
    return [...GENERIC_SUGGESTION_KEYS];
  }

  const authorized = TOOL_SUGGESTION_RULES.filter((rule) =>
    hasPermissions(authz.permissions, authz.isSuperAdmin, rule.permission),
  );

  if (authorized.length === 0) {
    return [...GENERIC_SUGGESTION_KEYS];
  }

  const normalizedPageKey = pageKey?.toLowerCase();
  const ordered = normalizedPageKey
    ? [
        ...authorized.filter((rule) =>
          rule.pageKeyHints.some((hint) => normalizedPageKey.includes(hint)),
        ),
        ...authorized.filter(
          (rule) => !rule.pageKeyHints.some((hint) => normalizedPageKey.includes(hint)),
        ),
      ]
    : authorized;

  const picked: AgentSuggestionKey[] = ordered.slice(0, MAX_SUGGESTIONS).map((rule) => rule.key);

  if (picked.length < MIN_SUGGESTIONS) {
    picked.push(GENERIC_SUGGESTION_KEYS[0]!);
  }

  return picked;
}
