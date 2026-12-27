import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { expect, it } from "vitest";

import { UserImportDialog } from "@/components/system/user-import-dialog";
import zh from "@/i18n/messages/zh-CN";
it("renders cleanly in SSR when closed", () => {
  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <UserImportDialog onOpenChange={() => {}} open={false} />
      </IntlProvider>
    </QueryClientProvider>,
  );
  expect(html).toBe("");
});
