import { z } from "zod";

import { defineDomainEvent } from "./index";

const userId = z.strictObject({ id: z.string() });
const user = userId.extend({ username: z.string(), name: z.string(), deptId: z.int().nullable() });
const numericId = z.strictObject({ id: z.int() });
const role = numericId.extend({ code: z.string(), name: z.string() });
const department = numericId.extend({ name: z.string(), parentId: z.int().nullable() });

function core<const T extends string, S extends z.ZodType>(type: T, payloadSchema: S) {
  return defineDomainEvent({
    type,
    group: type.split(".")[0]!,
    payloadSchema,
    labelKey: `domainEvents.${type}.label`,
    descriptionKey: `domainEvents.${type}.description`,
  });
}

const publication = z.strictObject({
  definitionId: z.int(),
  slug: z.string(),
  versionNumber: z.int(),
  rolledBackFromVersion: z.int().nullable(),
  actorId: z.string(),
});
export const coreDomainEvents = [
  core("agent.definition.published", publication),
  core("agent.definition.rolled_back", publication),
  core("user.created", user),
  core("user.updated", user),
  core("user.status_changed", userId.extend({ username: z.string(), banned: z.boolean() })),
  core("user.deleted", userId),
  core("role.created", role),
  core("role.updated", role),
  core("role.deleted", numericId),
  core("department.created", department),
  core("department.updated", department),
  core("department.deleted", numericId),
  core("notice.published", numericId.extend({ title: z.string(), publicationNumber: z.int() })),
] as const;
