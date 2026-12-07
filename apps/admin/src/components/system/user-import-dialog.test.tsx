import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { isValidUserImportFile, UserImportDialog } from "./user-import-dialog";

describe("UserImportDialog", () => {
  it("renders cleanly in SSR when closed", () => {
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <UserImportDialog onOpenChange={() => {}} open={false} />
      </QueryClientProvider>,
    );
    expect(typeof html).toBe("string");
  });

  it("validates .xlsx extension, non-empty content, and 10 MB size ceiling", () => {
    const valid = new File(["PK\x03\x04content"], "users.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    expect(isValidUserImportFile(valid)).toEqual({ ok: true });

    const wrongExt = new File(["a,b\n1,2"], "users.csv", { type: "text/csv" });
    expect(isValidUserImportFile(wrongExt).ok).toBe(false);

    const empty = new File([], "empty.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    expect(isValidUserImportFile(empty).ok).toBe(false);

    const oversized = {
      name: "huge.xlsx",
      size: 11 * 1024 * 1024,
    } as File;
    expect(isValidUserImportFile(oversized).ok).toBe(false);
  });
});
