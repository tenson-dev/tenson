import { setTimeout as delay } from "node:timers/promises";

import { sandboxInputPath, type SandboxOutputFile } from "@tenson/agent/code-mode";
import { runtimeSkillFilter, threadOwner, type AgentAuthContext } from "@tenson/agent/server";
import { schema, type DatabaseTransaction } from "@tenson/db";
import {
  AGENT_ATTACHMENT_MAX_FILES,
  AGENT_ATTACHMENT_READ_PERMISSIONS,
  AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
  AGENT_ATTACHMENT_MIME_EXTENSIONS as formats,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  PERMISSIONS,
  hasPermissions,
  validateUploadFileMeta,
  type AuthzSnapshot,
  sandboxExecution,
} from "@tenson/shared";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { writeAttachmentReferences } from "../../attachments/service";
import { hasActiveUserSession } from "../../sessions/store";
import { readMedia } from "../../storage/transport/content";
import { agentDraft, agentDraftFilter } from "../attachments/draft";
import { inChat, referenceThread, chatAttachmentField } from "../attachments/links";
import { readableChatFiles } from "../attachments/readability";
import { messageRecordId, metadata, currentAttachmentActor } from "../attachments/references";
import type { AgentServices } from "../chat/runtime";
import { visibleTo } from "../definitions/access";
import { agentPrincipal } from "../policy/principal";
import { builtinSkills } from "../skills/builtins";

const {
  sysFiles: files,
  sysAttachments: links,
  agentThreads: threads,
  agentDefinitions: definitions,
} = schema;
function scope(context: AgentAuthContext) {
  const { threadId, agentId } = context.agentRun!;
  return { threadId, agentId, apiKeyId: context.apiKeyId ?? null };
}
export const scriptInput = sandboxExecution
  .pick({ skillSlug: true, scriptPath: true })
  .required()
  .strict();

async function skillInputs(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  agentId: string,
  { skillSlug, scriptPath }: z.output<typeof scriptInput>,
  definitionVersionId?: number,
) {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillSlug) ||
    !scriptPath.startsWith("scripts/") ||
    !sandboxInputPath.safeParse("skill/" + scriptPath).success
  )
    throw new Error("FORBIDDEN");
  const { agentSkills: skills, agentSkillFiles: files } = schema;
  // One statement sees the entry and all siblings from the same archive, even during a sync.
  const bundle = await tx
    .select({ path: files.path, kind: files.kind, content: files.content })
    .from(files)
    .innerJoin(skills, eq(files.skillId, skills.id))
    .where(
      and(
        runtimeSkillFilter(agentId, actor.permissions, builtinSkills, definitionVersionId),
        eq(skills.slug, skillSlug),
      ),
    );
  if (!bundle.some((file) => file.kind === "script" && file.path === scriptPath))
    throw new Error("FORBIDDEN");
  return bundle.map(({ path, content }) => ({
    path: "skill/" + path,
    content,
    readOnly: true as const,
  }));
}

export async function executionInputs(
  runtime: AgentServices,
  context: AgentAuthContext,
  signal: AbortSignal,
  diskMb: number,
  script?: z.output<typeof scriptInput>,
  definitionVersionId?: number,
) {
  const draft = scope(context);
  const { actor, rows, bundle } = await runtime.db.transaction(async (tx) => {
    const actor = await agentPrincipal(tx, runtime, context);
    if (
      context.impersonatedBy ||
      !actor ||
      !hasPermissions(
        actor.permissions,
        actor.isSuperAdmin,
        [PERMISSIONS.AGENT_CODE_EXECUTE, PERMISSIONS.AGENT_CHAT],
        "ALL",
      ) ||
      (!context.automationId &&
        !context.apiKeyId &&
        (!context.sessionId || !(await hasActiveUserSession(tx, actor.userId, context.sessionId))))
    )
      throw new Error("FORBIDDEN");
    const versions = schema.agentDefinitionVersions;
    const pinnedCodeMode =
      definitionVersionId !== undefined
        ? sql`EXISTS (
            SELECT 1 FROM ${versions} pv
            WHERE pv.id = ${definitionVersionId}
              AND pv.definition_id = ${definitions.id}
              AND pv.code_mode_enabled = true
          )`
        : undefined;
    const [owned] = await tx
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(definitions, eq(definitions.slug, threads.agentId))
      .innerJoin(versions, eq(versions.id, definitions.publishedVersionId))
      .where(
        and(
          eq(threads.id, draft.threadId),
          threadOwner({ ...draft, userId: actor.userId }),
          visibleTo(actor),
          eq(versions.codeModeEnabled, true),
          pinnedCodeMode,
        ),
      );
    if (!owned) throw new Error("FORBIDDEN");
    const bundle = script
      ? await skillInputs(tx, actor, draft.agentId, script, definitionVersionId)
      : [];
    if (
      !runtime.fileStorage.isConfigured ||
      !hasPermissions(actor.permissions, actor.isSuperAdmin, AGENT_ATTACHMENT_READ_PERMISSIONS)
    )
      return { actor, rows: [], bundle };
    const rows = await tx
      .selectDistinct({ file: files })
      .from(links)
      .innerJoin(files, eq(files.id, links.fileId))
      .where(
        and(
          inChat,
          eq(referenceThread, draft.threadId),
          readableChatFiles(tx, actor, { ...draft, enableDemoModules: runtime.enableDemoModules }),
        ),
      )
      .orderBy(files.id);
    return { actor, rows, bundle };
  });
  // Keep the API's in-memory transfer bounded even for a long-lived thread.
  const bundleBytes = bundle.reduce((sum, file) => sum + file.content.byteLength, 0);
  if (
    rows.reduce((sum, { file }) => sum + file.sizeBytes, bundleBytes) >
    Math.min(diskMb, 32) * 1024 * 1024
  )
    throw DomainError.badRequest("errors.invalidInput");
  const inputFiles = await Promise.all(
    rows.map(async ({ file }) => ({
      path: "inputs/" + file.id + "/" + file.originalName,
      mimeType: file.mimeType,
      content: await readMedia(runtime.objectStorage, file, signal),
      readOnly: true as const,
    })),
  );
  return { actor, inputFiles: [...bundle, ...inputFiles] };
}
const allowed = {
  "image/png": formats["image/png"],
  "image/jpeg": formats["image/jpeg"],
  "image/webp": formats["image/webp"],
  "text/csv": [".csv"],
  "text/plain": [".txt", ".md"],
  "application/json": [".json"],
  "application/pdf": [".pdf"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
};
export async function storeOutputs(
  runtime: AgentServices,
  context: AgentAuthContext,
  actor: AuthzSnapshot,
  outputs: SandboxOutputFile[],
  signal: AbortSignal,
) {
  const storage = runtime.fileStorage;
  if (
    !storage.isConfigured ||
    !hasPermissions(actor.permissions, actor.isSuperAdmin, AGENT_ATTACHMENT_UPLOAD_PERMISSIONS) ||
    outputs.length > AGENT_ATTACHMENT_MAX_FILES ||
    outputs.reduce((sum, f) => sum + f.content.byteLength, 0) > 10 * 1024 * 1024
  )
    return [];
  const ids: number[] = [];
  for (const { path, mimeType: declaredType, sizeBytes, content } of outputs) {
    // The Agent Attachment pipeline stores Markdown as plain text.
    const mimeType =
      declaredType === "text/markdown" && path.toLowerCase().endsWith(".md")
        ? "text/plain"
        : declaredType;
    const fileName = path.split("/").at(-1)!;
    if (
      sizeBytes !== content.byteLength ||
      !validateUploadFileMeta({
        fileName,
        mimeType,
        sizeBytes,
        maxSizeBytes: Math.min(storage.maxUploadSizeBytes, 5 * 1024 * 1024),
        allowedMimeExtensions: allowed,
      }).ok
    )
      continue;
    try {
      const file = await storage.storeDraft(
        {
          fileName,
          mimeType,
          sizeBytes,
          bizType: FILE_BIZ_TYPES.AGENT_ATTACHMENT,
          draft: agentDraft(scope(context)),
        },
        actor,
        content,
        signal,
      );
      ids.push(file.id);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  if (!ids.length) return [];
  // The Worker only sees committed drafts. Never hold a transaction while waiting for a verdict.
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const [pending] = await runtime.db
      .select({ id: files.id })
      .from(files)
      .where(and(inArray(files.id, ids), eq(files.status, FILE_STATUSES.PENDING_SCAN)))
      .limit(1);
    if (!pending) break;
    await delay(250, undefined, { signal });
  }
  return ids;
}
export async function bindOutputs(
  tx: DatabaseTransaction,
  runtime: AgentServices,
  context: AgentAuthContext,
  ids: number[],
  messageId: string,
) {
  if (!ids.length) return [];
  const actor = await currentAttachmentActor(tx, runtime, context);
  if (
    !actor ||
    !hasPermissions(
      actor.permissions,
      actor.isSuperAdmin,
      [PERMISSIONS.AGENT_CODE_EXECUTE, ...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS],
      "ALL",
    )
  )
    return [];
  const draft = scope(context);
  const released = await tx
    .select()
    .from(files)
    .where(
      and(
        inArray(files.id, ids),
        agentDraftFilter(tx, actor, draft),
        eq(files.status, FILE_STATUSES.READY),
        gt(files.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .orderBy(files.id)
    .for("update");
  const firstUse = released.map((f) => f.id);
  if (!firstUse.length) return [];
  await writeAttachmentReferences(
    tx,
    firstUse.map((fileId, sortOrder) => ({
      ...chatAttachmentField,
      entityId: messageRecordId(draft.threadId, messageId),
      fileId,
      sortOrder,
      linkedBy: actor.userId,
    })),
    new Set(firstUse),
  );
  await tx
    .delete(schema.agentAttachmentDrafts)
    .where(inArray(schema.agentAttachmentDrafts.fileId, firstUse));
  return released.map((file) => ({ ...metadata(file), status: FILE_STATUSES.READY }));
}
