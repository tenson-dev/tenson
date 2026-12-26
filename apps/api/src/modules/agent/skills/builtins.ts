import { packagedSkill, type BoundSkill } from "@tenson/agent/server";
import type { schema } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";

type Definition = Pick<
  typeof schema.agentDefinitionVersions.$inferSelect,
  "departmentAuditSkill" | "tools"
>;
type Mode = "chat" | "automation" | "delegation";

export const departmentAudit = {
  ...packagedSkill("dept-audit-export", [
    PERMISSIONS.SYSTEM_USER_LIST,
    PERMISSIONS.SYSTEM_USER_EXPORT,
  ]),
  bound: (definition: Definition) => definition.departmentAuditSkill,
};

export const builtinSkills = [
  departmentAudit,
  {
    ...packagedSkill("schedule", [PERMISSIONS.AGENT_AUTOMATION_CREATE]),
    bound: (definition: Definition, mode: Mode) =>
      mode === "chat" && definition.tools.includes("createMyAutomation"),
  },
];

export function builtinSkill(slug: string) {
  return builtinSkills.find((skill) => skill.slug === slug);
}

export function bindSkills(definition: Definition, mode: Mode): BoundSkill[] {
  return builtinSkills.map((skill) => ({ ...skill, enabled: skill.bound(definition, mode) }));
}
