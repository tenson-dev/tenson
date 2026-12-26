import { useQueryClient } from "@tanstack/react-query";
import type { RetryReceipt } from "@tenson/agent/client";
import type { InvalidAttachment } from "@tenson/shared";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/api/query-keys";

export interface SubmissionResult {
  accepted: boolean;
  clearSkill: boolean;
  error?: string;
  invalidAttachments?: InvalidAttachment[];
}

const failureKeys = {
  message: "failed",
  retry: "retryFailed",
  attachments: "attachmentSendFailed",
} as const;

export function useSubmissionResult() {
  const t = useTranslations("shell.copilot");
  const client = useQueryClient();

  return (receipt: RetryReceipt, kind: keyof typeof failureKeys): SubmissionResult => {
    if (receipt.accepted) return { accepted: true, clearSkill: true };
    const { details, status } = receipt;
    if (details && "invalidAttachments" in details && kind === "attachments")
      return { accepted: false, clearSkill: false, invalidAttachments: details.invalidAttachments };

    const reason = details && "reasonCode" in details ? details.reasonCode : undefined;
    const rejected = (error: string): SubmissionResult => ({
      accepted: false,
      clearSkill: false,
      error,
    });
    function overrideRejected(error: string) {
      void invalidateQueryScope(client, INVALIDATE_SCOPES.agentCapabilities);
      return rejected(error);
    }
    if (status === 402) return rejected(t("attachmentQuota"));
    if (status === 429) return rejected(t("attachmentThrottled"));
    switch (reason) {
      case "APPROVAL_BOUNDARY_CONFLICT":
        return rejected(t("editBlockedByApproval"));
      case "THREAD_BUSY":
        return rejected(t("retryBusy"));
      case "NOT_LATEST_TURN":
        return rejected(t("regenerateNotLatest"));
      case "MESSAGE_NOT_FOUND":
        return rejected(t("retryMessageNotFound"));
      case "ATTACHMENT_BUDGET_EXCEEDED":
        return rejected(t("attachmentBudget"));
      case "SKILL_UNAVAILABLE":
        return { accepted: false, clearSkill: true, error: t("skills.unavailable") };
      case "MODEL_OVERRIDE_DISABLED":
        return overrideRejected(t("modelOverride.disabled"));
      case "MODEL_OVERRIDE_INVALID":
        return overrideRejected(t("modelOverride.invalid"));
      case "REASONING_EFFORT_UNSUPPORTED":
        return overrideRejected(t("modelOverride.effortUnsupported"));
      default:
        return rejected(t(failureKeys[kind]));
    }
  };
}
