import { Confirmation } from "@tenson/ui/ai-elements/confirmation";
import type { ComponentProps } from "react";
import { useTranslations } from "use-intl";

export function ToolConfirmation({
  toolName,
  ...props
}: Omit<ComponentProps<typeof Confirmation>, "agentConfirm" | "submitLabel" | "cancelLabel"> & {
  toolName: string;
}) {
  const chat = useTranslations("shell.copilot");
  const inbox = useTranslations("agent.runs.inbox");
  return (
    <Confirmation
      {...props}
      submitLabel={chat("approve")}
      cancelLabel={chat("reject")}
      agentConfirm={{
        submit: inbox("approveConsequence", { tool: toolName }),
        cancel: inbox("rejectConsequence", { tool: toolName }),
      }}
    />
  );
}
