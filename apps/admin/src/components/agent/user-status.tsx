import { Link } from "@tanstack/react-router";
import {
  approvalSchema,
  createAgentClient,
  defineFormInterrupt,
  toolDefinition,
} from "@workspace/agent/client";
import type { InterruptProps, ToolProps } from "@workspace/agent/ui";
import { PERMISSIONS, userStatusForm, userStatusProposal } from "@workspace/shared";
import { FormInterruptCard, InterruptChoice } from "@workspace/ui/blocks/form-interrupt-card";
import { HitlApprovalCard } from "@workspace/ui/blocks/hitl-approval-card";
import { Field, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { useHasPermission } from "../../lib/authz";

// Schema only: the browser can review arguments but never executes this tool.
const tools = [
  toolDefinition({ ...userStatusProposal, needsApproval: true, approvalSchema }).client(),
] as const;
export const options = {
  ...createAgentClient({ agentId: "copilot" }),
  tools,
  interrupts: [defineFormInterrupt(userStatusForm)] as const,
};

function StatusChoice({
  banned,
  setBanned,
  disabled,
  segmented,
}: {
  segmented?: boolean;
  banned: boolean | null;
  setBanned: (next: boolean) => void;
  disabled: boolean;
}) {
  const t = useTranslations("shell.copilot");
  return (
    <InterruptChoice
      label={t("status")}
      items={[
        { value: "enable", label: t("enable") },
        { value: "disable", label: t("disable") },
      ]}
      value={banned === null ? null : banned ? "disable" : "enable"}
      onChange={(value) => setBanned(value === "disable")}
      disabled={disabled}
      segmented={segmented}
    />
  );
}

export function UserStatusScope({ interrupt }: InterruptProps<typeof options, "userStatusScope">) {
  const t = useTranslations("shell.copilot");
  const users = interrupt.payload?.users ?? [];
  const [id, setId] = useState(users.length === 1 ? users[0]!.id : null);
  const [banned, setBanned] = useState<boolean | null>(null);
  const disabled = !interrupt.canResolve || !["pending", "error"].includes(interrupt.status);
  return (
    <FormInterruptCard
      title={t("scope")}
      submitLabel={t("next")}
      cancelLabel={t("cancel")}
      disabled={disabled}
      invalid={!id || banned === null}
      onCancel={interrupt.cancel}
      onSubmit={() => {
        if (id && banned !== null) interrupt.resolveInterrupt({ id, banned });
      }}
    >
      <InterruptChoice
        label={t("user")}
        items={users.map((user) => ({ value: user.id, label: `${user.name} (@${user.username})` }))}
        value={id}
        onChange={setId}
        disabled={disabled}
      />
      <StatusChoice banned={banned} setBanned={setBanned} disabled={disabled} />
    </FormInterruptCard>
  );
}

export function UserStatusApproval({
  interrupt,
}: InterruptProps<typeof options, "updateUserStatus">) {
  const t = useTranslations("shell.copilot");
  const reasonId = useId();
  const original = interrupt.originalArgs;
  const [banned, setBanned] = useState(original.banned);
  const [reason, setReason] = useState(original.banReason ?? "");
  const disabled = !interrupt.canResolve || !["pending", "error"].includes(interrupt.status);
  const banReason = banned ? reason.trim() : "";
  const changed = banned !== original.banned || banReason !== (original.banReason ?? "");
  return (
    <HitlApprovalCard
      title={t("review")}
      submitLabel={t("approve")}
      cancelLabel={t("reject")}
      disabled={disabled}
      changes={[
        {
          label: t("status"),
          before: t(original.banned ? "disable" : "enable"),
          after: t(banned ? "disable" : "enable"),
        },
        { label: t("reason"), before: original.banReason ?? "", after: banReason },
      ]}
      onCancel={() => interrupt.resolveInterrupt(false, { payload: {} })}
      onSubmit={() =>
        interrupt.resolveInterrupt(true, {
          payload: {},
          ...(changed && { editedArgs: { ...original, banned, banReason } }),
        })
      }
    >
      <p className="wrap-anywhere">
        {t("user")}: @{original.username}
      </p>
      <StatusChoice banned={banned} setBanned={setBanned} disabled={disabled} segmented />
      {banned && (
        <Field>
          <FieldLabel htmlFor={reasonId}>{t("reason")}</FieldLabel>
          <Input
            id={reasonId}
            disabled={disabled}
            maxLength={200}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{t("warning")}</p>
        </Field>
      )}
      <p className="text-xs wrap-anywhere text-muted-foreground select-all">
        {t("approvalId", { id: interrupt.id })}
      </p>
    </HitlApprovalCard>
  );
}

export function UserStatusResult({ result }: ToolProps<typeof options, "updateUserStatus">) {
  const t = useTranslations("shell.copilot");
  const canTrace = useHasPermission(PERMISSIONS.LOG_AUDIT_LIST);
  if (!result || result.state === "streaming") return null;
  const id = result.metadata?.interruptId;
  if (result.outcome === "denied") return <p>{t("declined")}</p>;
  if (typeof id !== "string") return <p>{t("failed")}</p>;
  return (
    <p>
      {t("changed")}{" "}
      <span className="block text-xs wrap-anywhere text-muted-foreground select-all">
        {canTrace ? (
          <Link
            className="underline"
            to="/logs/audit"
            search={{ actorType: "agent", interruptId: id }}
          >
            {t("approvalId", { id })}
          </Link>
        ) : (
          t("approvalId", { id })
        )}
      </span>
    </p>
  );
}
