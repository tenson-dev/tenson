import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { ChangePasswordPanel } from "@/components/account/change-password";
import { LoginDeviceList } from "@/components/account/login-devices";
import zh from "@/i18n/messages/zh-CN";
import {
  createChangePasswordFormSchema,
  createResetPasswordFormSchema,
} from "@/lib/auth/password-form";

describe("账号安全表单", () => {
  it("修改和重置密码都要求两次输入一致", () => {
    const changePasswordFormSchema = createChangePasswordFormSchema(12);
    const resetPasswordFormSchema = createResetPasswordFormSchema(12);
    const mismatched = { newPassword: "NewPassword123", confirmPassword: "Different123" };
    expect(resetPasswordFormSchema.safeParse(mismatched).error?.issues).toContainEqual(
      expect.objectContaining({
        path: ["confirmPassword"],
        message: "validation.passwordMismatch",
      }),
    );
    const result = changePasswordFormSchema.safeParse({
      currentPassword: "OldPassword123",
      revokeOtherSessions: true,
      ...mismatched,
    });
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: ["confirmPassword"] }),
    );
  });

  it("按当前设置校验新密码，历史短密码仍可作为当前密码", () => {
    const min = 20;
    const currentPassword = "Old123!";
    const short = "Valid123!";
    const nextPassword = "A1".repeat(min / 2);
    const change = createChangePasswordFormSchema(min);
    const reset = createResetPasswordFormSchema(min);
    expect(
      change.safeParse({
        currentPassword,
        revokeOtherSessions: false,
        newPassword: short,
        confirmPassword: short,
      }).error?.issues,
    ).toContainEqual(expect.objectContaining({ path: ["newPassword"], minimum: min }));
    expect(
      reset.safeParse({ newPassword: short, confirmPassword: short }).error?.issues,
    ).toContainEqual(expect.objectContaining({ path: ["newPassword"], minimum: min }));
    expect(
      change.safeParse({
        currentPassword,
        revokeOtherSessions: false,
        newPassword: nextPassword,
        confirmPassword: nextPassword,
      }).success,
    ).toBe(true);
    expect(
      reset.safeParse({ newPassword: nextPassword, confirmPassword: nextPassword }).success,
    ).toBe(true);
  });

  it("当前设备没有退出操作，模拟登录期间其他设备也不可退出", () => {
    const session = {
      ipAddress: "192.0.2.10",
      userAgent: null,
      operatingSystem: "Windows",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-08T00:00:00.000Z",
    };
    const html = renderToStaticMarkup(
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <LoginDeviceList
          disabled
          items={[
            { ...session, id: "other", isCurrent: false, browser: "Firefox" },
            { ...session, id: "current", isCurrent: true, browser: "Chrome" },
          ]}
          requestExit={() => undefined}
        />
      </IntlProvider>,
    );
    expect(html).toContain("当前设备");
    expect(html.indexOf("当前设备")).toBeLessThan(html.indexOf("Firefox"));
    expect(html).not.toContain("退出设备 Chrome");
    expect(html.match(/<button[^>]+>/u)?.[0]).toContain('disabled=""');
    expect(html).toContain("退出设备 Firefox");
  });

  it("仅通过外部身份登录的用户显示无本地密码提示", () => {
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
          <ChangePasswordPanel hasPassword={false} passwordMinLength={8} readOnly={false} />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain(zh.account.ssoOnlyPasswordNotice);
    expect(html).not.toContain('id="current-password"');
  });
});
