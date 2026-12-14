import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useTranslations } from "use-intl";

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
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full sm:max-w-xl" side="right">
        <SheetHeader>
          <SheetTitle>
            {t("loginLogDetails")}
            {log ? ` #${log.id}` : ""}
          </SheetTitle>
          <SheetDescription>{t("loginLogDetailDescription")}</SheetDescription>
        </SheetHeader>

        {log ? (
          <SheetBody className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
              <Field label={t("signInTime")}>{formatDateTime(log.createdAt)}</Field>
              <Field label={t("result")}>
                <DictTag code={DICT_CODES.LOGIN_STATUS} value={log.status} />
              </Field>
              <Field label={t("loginUser")}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{log.username}</span>
                  {log.userArchived ? (
                    <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                  ) : null}
                </div>
                {log.userName ? (
                  <div className="text-[11px] text-muted-foreground">{log.userName}</div>
                ) : null}
                {log.userId && !log.userArchived ? (
                  <Link
                    className="text-[11px] text-primary underline-offset-2 hover:underline"
                    search={{ keyword: log.username }}
                    to="/system/users"
                  >
                    {t("viewUser")}
                  </Link>
                ) : null}
              </Field>
              <Field label={t("sourceIp")}>
                <span className="font-mono">{log.ip ?? "-"}</span>
              </Field>
            </div>

            <section className="space-y-1.5">
              <h3 className="text-sm font-medium">{t("failureReason")}</h3>
              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 break-words whitespace-pre-wrap">
                {log.failReason ?? "-"}
              </div>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-medium">{t("clientUserAgent")}</h3>
              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-[11px] break-all whitespace-pre-wrap">
                {log.userAgent ?? "-"}
              </div>
            </section>
          </SheetBody>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
