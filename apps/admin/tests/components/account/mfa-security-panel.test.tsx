import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { MfaSecurityPanel } from "@/components/account/mfa-security-panel";
import en from "@/i18n/messages/en-US";
import zh from "@/i18n/messages/zh-CN";

describe("MfaSecurityPanel", () => {
  it("hides MFA factors and displays impersonation isolation notice when readOnly is true", () => {
    const queryClient = new QueryClient();
    const zhHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
          <MfaSecurityPanel readOnly />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(zhHtml).toContain("模拟登录期间已隐藏目标用户的多因素认证信息");
    expect(zhHtml).not.toContain("绑定身份验证器");
    expect(zhHtml).not.toContain("添加通行密钥");

    const enHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <MfaSecurityPanel readOnly />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(enHtml).toContain("MFA factors are hidden and cannot be added or removed");
  });
});
