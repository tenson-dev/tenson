import type { ApiComponents } from "@tenson/api-client";
import { REDACTED_VALUE } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Textarea } from "@tenson/ui/components/textarea";
import { useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAdminForm } from "../../form/admin-form";
import { buildFieldDiffRows } from "../../logs/audit-diff-sheet";

type Approval = ApiComponents["schemas"]["AgentApproval"];
type Decision = ApiComponents["schemas"]["AgentApprovalDecision"];

export function usePendingApprovals(enabled: boolean, active: boolean) {
  return $api.useQuery(
    "get",
    "/api/agent/approvals/pending-mine",
    {},
    {
      enabled,
      refetchInterval: active ? 5000 : 30000,
      refetchOnWindowFocus: "always",
    },
  );
}

export function PersonalApprovalSheet({ item, close }: { item: Approval; close: () => void }) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="wrap-anywhere">{item.toolName}</SheetTitle>
          <SheetDescription>{item.agentId}</SheetDescription>
        </SheetHeader>
        <Review item={item} close={close} />
      </SheetContent>
    </Sheet>
  );
}

function parseArguments(text: string) {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}
function ArgumentChanges({ original, edited }: { original: unknown; edited: unknown }) {
  const t = useTranslations("agent.runs");
  if (!edited) return null;
  const changes = buildFieldDiffRows(original, edited).filter(
    (change) => change.kind !== "unchanged",
  );
  if (!changes.length) return null;
  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm">
      <h3 className="font-medium">{t("argsDiffTitle")}</h3>
      {changes.map((change) => (
        <div key={change.key} className="grid gap-1 font-mono text-xs break-all">
          <span>{change.key}</span>
          <del className="text-muted-foreground">{change.before}</del>
          <ins>{change.after}</ins>
        </div>
      ))}
    </section>
  );
}

export function Review({
  item,
  close,
  openRun,
}: {
  item: Approval;
  close: () => void;
  openRun?: () => void;
}) {
  const t = useTranslations("agent.runs.inbox");
  const action = useApiAction();
  const errorId = useId();
  const [now, setNow] = useState<number>();
  const [invalid, setInvalid] = useState<"invalid" | "masked">();
  const pending = item.status === "pending";
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    if (!pending || !item.expiresAt) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [pending, item.expiresAt]);
  const minutes =
    item.expiresAt && now !== undefined
      ? Math.ceil((Date.parse(item.expiresAt) - now) / 60000)
      : undefined;
  const expired =
    item.status === "expired" ||
    (item.status === "pending" && minutes !== undefined && minutes <= 0);
  const disabled = expired || action.pending || !pending || now === undefined;
  const original = JSON.stringify(item.originalArgs, null, 2);
  const defaultValues: Pick<Decision, "decision"> & { args: string; reason: string } = {
    args: original,
    reason: "",
    decision: "approve",
  };
  const form = useAdminForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      if (disabled) return;
      const body: Decision = { decision: value.decision, reason: value.reason.trim() || undefined };
      // Unchanged redacted arguments must never replace the original tool input.
      if (value.decision === "approve" && value.args !== original) {
        const edited = parseArguments(value.args);
        if (!edited) {
          setInvalid("invalid");
          return;
        }
        const json = JSON.stringify(edited);
        if (
          [REDACTED_VALUE, "****", "[MAX_DEPTH]"].some(
            (marker) => original.includes(marker) && json.includes(marker),
          )
        ) {
          setInvalid("masked");
          return;
        }
        body.editedArgs = edited;
      }
      await action.run(
        (api) =>
          api.POST("/api/agents/approvals/{interruptId}/decide", {
            params: { path: { interruptId: item.interruptId } },
            body,
          }),
        {
          fallbackError: t("failed"),
          successMessage: t("success"),
          invalidateKeys: [...INVALIDATE_SCOPES.agentApprovals, ...INVALIDATE_SCOPES.agentRuns],
          onSuccess: close,
        },
      );
    },
  });
  function decide(decision: Decision["decision"]) {
    form.setFieldValue("decision", decision);
    void form.handleSubmit();
  }
  return (
    <>
      <SheetBody className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <DictBadge variant={pending && !expired ? "warning" : "secondary"}>
            {expired
              ? t("expired")
              : pending && minutes
                ? t("remaining", { minutes })
                : t(item.status)}
          </DictBadge>
          {openRun && (
            <Button type="button" variant="link" onClick={openRun}>
              {t("run")}
            </Button>
          )}
        </div>
        <form.AppField name="args">
          {(field) => (
            <field.Control label={t("args")}>
              {(attrs) => (
                <Textarea
                  {...attrs}
                  aria-invalid={invalid ? true : undefined}
                  aria-describedby={invalid ? errorId : attrs["aria-describedby"]}
                  data-invalid={invalid ? "true" : undefined}
                  className="font-mono text-xs"
                  rows={10}
                  spellCheck={false}
                  value={field.state.value}
                  readOnly={disabled}
                  onChange={(e) => {
                    field.handleChange(e.target.value);
                    setInvalid(undefined);
                  }}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
        {invalid && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {t(invalid)}
          </p>
        )}
        <form.Subscribe selector={(state) => state.values.args}>
          {(args) => (
            <ArgumentChanges
              original={item.originalArgs}
              edited={
                pending ? (args === original ? undefined : parseArguments(args)) : item.editedArgs
              }
            />
          )}
        </form.Subscribe>
        {pending && !expired ? (
          <form.AppField name="reason">
            {(field) => (
              <field.Textarea label={t("reason")} rows={3} maxLength={200} disabled={disabled} />
            )}
          </form.AppField>
        ) : item.approverName || item.decisionReason ? (
          <p className="text-sm text-muted-foreground">
            {[item.approverName, item.decisionReason].filter(Boolean).join(" · ")}
          </p>
        ) : null}
      </SheetBody>
      {pending && (
        <SheetFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            data-agent-confirm={t("rejectConsequence", { tool: item.toolName })}
            onClick={() => decide("reject")}
          >
            {t("reject")}
          </Button>
          <Button
            type="button"
            data-agent-confirm={t("approveConsequence", { tool: item.toolName })}
            disabled={disabled}
            onClick={() => decide("approve")}
          >
            {t("approve")}
          </Button>
        </SheetFooter>
      )}
    </>
  );
}
