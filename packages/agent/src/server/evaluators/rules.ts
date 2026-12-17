export type GuardViolation = "permission" | "skill" | "redaction" | "data_scope";
export type Rule =
  | { name: "approval_outcome"; decision: "approved" | "edited" | "rejected" }
  | { name: "runtime_guard_pass"; violations: GuardViolation[] }
  | { name: "task_execution_success"; status: "completed" | "failed" };

export function evaluateRule(rule: Rule) {
  switch (rule.name) {
    case "approval_outcome":
      return { approved: 1, edited: 0.5, rejected: 0 }[rule.decision];
    case "runtime_guard_pass":
      return Number(rule.violations.length === 0);
    case "task_execution_success":
      return Number(rule.status === "completed");
  }
}
