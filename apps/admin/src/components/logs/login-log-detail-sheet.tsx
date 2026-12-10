import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES } from "@workspace/shared";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";

import { useAdminDateTime } from "../../lib/date";
import { DictTag } from "../dict-tag";

type LoginLogItem = ApiComponents["schemas"]["LoginLogItem"];

export interface LoginLogDetailSheetProps {
  log: LoginLogItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

export function LoginLogDetailSheet({ log, open, onOpenChange }: LoginLogDetailSheetProps) {
  const formatDateTime = useAdminDateTime();
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl" side="right">
        <SheetHeader className="border-b border-border/70 pb-4">
          <SheetTitle>登录日志详情 {log ? `#${log.id}` : ""}</SheetTitle>
          <SheetDescription>查看单次认证尝试的完整失败原因与客户端 User-Agent。</SheetDescription>
        </SheetHeader>

        {log ? (
          <div className="space-y-4 p-6 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
              <Field label="登录时间">{formatDateTime(log.createdAt)}</Field>
              <Field label="结果">
                <DictTag code={DICT_CODES.LOGIN_STATUS} value={log.status} />
              </Field>
              <Field label="登录用户">
                <div className="font-medium">{log.username}</div>
                {log.userName ? (
                  <div className="text-[11px] text-muted-foreground">{log.userName}</div>
                ) : null}
                {log.userId ? (
                  <Link
                    className="text-[11px] text-primary underline-offset-2 hover:underline"
                    search={{ keyword: log.username }}
                    to="/system/users"
                  >
                    查看用户
                  </Link>
                ) : null}
              </Field>
              <Field label="来源 IP">
                <span className="font-mono">{log.ip ?? "-"}</span>
              </Field>
            </div>

            <section className="space-y-1.5">
              <h3 className="text-sm font-medium">失败原因</h3>
              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 break-words whitespace-pre-wrap">
                {log.failReason ?? "-"}
              </div>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-medium">客户端 User-Agent</h3>
              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-[11px] break-all whitespace-pre-wrap">
                {log.userAgent ?? "-"}
              </div>
            </section>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
