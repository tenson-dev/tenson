import { EXPORT_BIZ_TYPES, EXPORT_JOB_STATUSES, type ExportBizType } from "@tenson/shared";
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";
import {
  EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS,
  EXPORT_POLL_OPEN_INTERVAL_MS,
  resolveExportJobViewState,
  resolveExportPollInterval,
} from "@/lib/excel/export-center";

import { projectJob, projectNames } from "../../../../tests/support/project-exports";

const t = createTranslator({ locale: "zh-CN", messages: zh, namespace: "exports" });

describe("export-center projection and polling rules", () => {
  it.each([
    ["zh-CN", zh, "项目列表", "已完成"],
    ["en-US", en, "Project list", "Completed"],
    ["ja-JP", ja, "プロジェクト一覧", "完了"],
  ] as const)(
    "renders a completed project from the test host in %s",
    (locale, messages, name, label) => {
      // The production client and messages remain closed. Only this test host adds the project catalog.
      const translate = createTranslator({
        locale,
        messages: { exports: { ...messages.exports, projects: projectNames[locale] } },
        namespace: "exports",
      });
      const view = resolveExportJobViewState(
        {
          ...projectJob,
          bizType: projectJob.bizType as ExportBizType,
          fileId: 12,
          expiresAt: "2026-06-11T00:00:00.000Z",
        },
        translate,
        Date.parse("2026-06-10T00:00:00.000Z"),
      );
      expect(view).toMatchObject({
        bizTypeLabel: name,
        badge: { label, variant: "success" },
        downloadable: true,
        errorMessage: null,
      });
      expect(messages.exports).not.toHaveProperty("projects");
    },
  );

  it.each([
    ["zh-CN", zh, "用户列表"],
    ["en-US", en, "User list"],
    ["ja-JP", ja, "ユーザー一覧"],
  ] as const)("renders the User export name in %s", (locale, messages, expected) => {
    const translate = createTranslator({ locale, messages, namespace: "exports" });
    expect(
      resolveExportJobViewState(
        {
          bizType: EXPORT_BIZ_TYPES.USERS,
          status: EXPORT_JOB_STATUSES.PENDING,
          errorCode: null,
          errorMessage: null,
          fileId: null,
          expiresAt: null,
        },
        translate,
      ).bizTypeLabel,
    ).toBe(expected);
  });

  it.each([
    ["zh-CN", zh, "重新选择"],
    ["en-US", en, "Select them again"],
    ["ja-JP", ja, "選択し直して"],
  ] as const)(
    "asks for a new selection in %s only when the Export Job reports a changed selection",
    (locale, messages, prompt) => {
      const translate = createTranslator({ locale, messages, namespace: "exports" });
      const failed = {
        bizType: EXPORT_BIZ_TYPES.USERS,
        status: EXPORT_JOB_STATUSES.FAILED,
        errorCode: null,
        errorMessage: "Upload failed",
        fileId: null,
        expiresAt: null,
      };
      expect(resolveExportJobViewState(failed, translate).errorMessage).toBe("Upload failed");
      const changed = resolveExportJobViewState(
        {
          ...failed,
          errorCode: "EXPORT_SELECTION_CHANGED",
          errorMessage: "Another locale",
        },
        translate,
      );
      expect(changed.errorMessage).toContain(prompt);
      expect(changed.downloadable).toBe(false);
    },
  );

  it("projects completed-but-expired jobs to expired badge and non-downloadable state", () => {
    const now = Date.parse("2026-06-10T00:00:00.000Z");

    const active = resolveExportJobViewState(
      {
        bizType: EXPORT_BIZ_TYPES.USERS,
        status: EXPORT_JOB_STATUSES.COMPLETED,
        errorCode: null,
        errorMessage: null,
        fileId: 12,
        expiresAt: "2026-06-12T06:00:00.000Z",
      },
      t,
      now,
    );
    expect(active.bizTypeLabel).toBe("用户列表");
    expect(active.badge).toEqual({ label: "已完成", variant: "success" });
    expect(active.downloadable).toBe(true);
    expect(active.countdown).toBe("剩余 2 天 6 小时");

    const expired = resolveExportJobViewState(
      {
        bizType: EXPORT_BIZ_TYPES.USERS,
        status: EXPORT_JOB_STATUSES.COMPLETED,
        errorCode: null,
        errorMessage: null,
        fileId: 12,
        expiresAt: "2026-06-09T23:59:59.000Z",
      },
      t,
      now,
    );
    expect(expired.badge).toEqual({ label: "已过期", variant: "secondary" });
    expect(expired.downloadable).toBe(false);
    expect(expired.countdown).toBe("已过期");
  });

  it("uses fast polling when open, slower fallback polling when closed with active jobs, and stops when idle", () => {
    expect(resolveExportPollInterval({ activeCount: 0, sheetOpen: true })).toBe(false);
    expect(resolveExportPollInterval({ activeCount: 0, sheetOpen: false })).toBe(false);
    expect(resolveExportPollInterval({ activeCount: 2, sheetOpen: true })).toBe(
      EXPORT_POLL_OPEN_INTERVAL_MS,
    );
    expect(resolveExportPollInterval({ activeCount: 1, sheetOpen: false })).toBe(
      EXPORT_POLL_CLOSED_ACTIVE_INTERVAL_MS,
    );
  });
});
