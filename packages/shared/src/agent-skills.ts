import { z } from "zod";

export const AGENT_SKILL_SLUG_MAX_LENGTH = 64;
export const AGENT_SKILL_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const agentSkillRefSchema = z
  .string()
  .min(1)
  .max(AGENT_SKILL_SLUG_MAX_LENGTH)
  .regex(AGENT_SKILL_SLUG_REGEX);

export type AgentSkillRef = z.output<typeof agentSkillRefSchema>;
