import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import zh from "../../i18n/messages/zh-CN";
import { changePasswordFormSchema, resetPasswordFormSchema } from "../../lib/password-form";
import { LoginDeviceList } from "./login-devices";
import { PasswordField } from "./password-field";

describe("账号安全表单", () => {
  it("修改和重置密码都要求两次输入一致", () => {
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

  it("模拟登录的密码输入不可编辑并保持标签关联", () => {
    const html = renderToStaticMarkup(
      <PasswordField
        disabled
        id="new-password-test"
        label="新密码"
        meta={{ isTouched: false, isValid: true, errors: [] }}
        name="newPassword"
        onValueChange={() => undefined}
        value=""
      />,
    );
    expect(html).toContain('for="new-password-test"');
    expect(html.match(/<input[^>]+>/u)?.[0]).toContain('disabled=""');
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
});
