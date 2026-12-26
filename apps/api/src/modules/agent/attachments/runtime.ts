import {
  attachmentPage,
  type AttachmentContext,
  type AttachmentInputs,
  type AttachmentMaterial,
  type AttachmentSelection,
  type AttachmentOperations,
  ChatRejected,
  documentTokens,
  redactChatText,
} from "@tenson/agent/server";
import type { schema } from "@tenson/db";
import type { InvalidAttachment, AttachmentFacts } from "@tenson/shared";

import type { ApiRuntime } from "../../../lib/runtime/api";
import { hashToken } from "../../sessions/store";
import { readMedia } from "../../storage/transport/content";
import { loadAgentMediaPolicy } from "../policy/settings";
import { imageViews, modelImageUrl } from "./derivatives";
import { audioRanges, type AudioRange } from "./media/audio";
import {
  DocumentError,
  INLINE_CHARACTERS,
  initialTexts,
  queryDocument,
  readDocument,
} from "./media/documents";
import { renderImage } from "./media/images";
import { pdfPlan, type PdfFacts, mapPdfImages, PDF_IMAGE_EDGE, PDF_IMAGE_BYTES } from "./media/pdf";
import { fileProbes, needsProbe, type Probe } from "./probes";
import { providerFile } from "./provider/files";
import {
  bindMessageFiles,
  currentAttachmentActor,
  metadata,
  rejectInvalid,
  releaseMessageFiles,
  submissionFiles,
  visibleMessageFiles,
} from "./references";
import { currentTarget } from "./transcription/store";

function timeLabel({ startMs, endMs }: AudioRange) {
  return "[" + startMs / 1000 + "s–" + endMs / 1000 + "s] ";
}

function overBudget() {
  return new ChatRejected(400, { reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
}

export function createAttachmentOperations(
  runtime: ApiRuntime,
  authSecret: string,
): AttachmentOperations {
  const { db, objectStorage } = runtime;
  async function allowed(
    input: AttachmentContext & { selections: AttachmentSelection[]; verifyTranscription?: boolean },
  ) {
    if (!input.selections.length || !runtime.fileStorage.isConfigured)
      return new Map<string, Map<number, schema.FileRow>>();
    return db.transaction(async (tx) => {
      const actor = await currentAttachmentActor(tx, runtime, input.auth);
      if (!actor) return new Map<string, Map<number, schema.FileRow>>();
      if (input.verifyTranscription && input.inputs?.transcription)
        await currentTarget(tx, input.inputs.transcription);
      return visibleMessageFiles(
        tx,
        actor,
        { ...input, apiKeyId: input.auth.apiKeyId, enableDemoModules: runtime.enableDemoModules },
        input.selections,
      );
    });
  }
  async function audit(
    input: AttachmentContext,
    selection: { messageId?: string; attachmentIds: number[] },
    statusCode: number,
  ) {
    const { userId, sessionId, apiKeyId, ip, agentRun } = input.auth;
    await runtime.agentAudit.record({
      agentId: input.agentId,
      userId,
      sessionId,
      apiKeyId,
      ip,
      action: "agent:attachment:read",
      statusCode,
      durationMs: 0,
      payload: {
        meta: {
          threadId: input.threadId,
          ...selection,
          runId: agentRun?.runId,
          traceId: agentRun?.traceId,
        },
      },
    });
  }
  function imageMaterial(
    file: schema.FileRow,
    facts: AttachmentFacts | undefined,
    input: AttachmentContext & { messageId: string },
    signal: AbortSignal,
  ): AttachmentMaterial {
    const item = metadata(file);
    const transport = input.inputs?.image;
    if (!transport || facts?.kind !== "image")
      return { ...item, text: "This image is unavailable for this model on this turn." };
    const { width, height, modelBytes, frames } = facts;
    const scale = Math.min(1, 2048 / Math.max(width, height));
    const tiles = Math.ceil((width * scale) / 512) * Math.ceil((height * scale) / 512);
    return {
      ...item,
      text:
        frames > 1
          ? "Animated image. Analyze only the first frame. 仅分析首帧。"
          : "Processed image.",
      media: {
        // Reserve the image and its enclosing part. Base64 affects the wire
        // limit, not the model's count of visual tokens.
        tokens: 85 + 170 * tiles + 24,
        encodedBytes: transport === "data" ? 4 * Math.ceil(modelBytes / 3) : 0,
        async load() {
          const selection = { messageId: input.messageId, attachmentIds: [file.id] };
          const visible = await allowed({ ...input, selections: [selection] });
          if (!visible.get(input.messageId)?.has(file.id))
            throw new Error("Image is no longer available");
          signal.throwIfAborted();
          if (transport === "url")
            return {
              type: "image",
              source: {
                type: "url",
                value: await modelImageUrl(runtime, { ...input, fileId: file.id }, signal),
              },
            };
          const data = await renderImage(await readMedia(objectStorage, file, signal));
          signal.throwIfAborted();
          if (data.length !== modelBytes) throw new Error("Image encoding changed");
          return {
            type: "image",
            source: { type: "data", mimeType: "image/webp", value: data.toString("base64") },
          };
        },
      },
    };
  }
  function pdfMaterial(
    file: schema.FileRow,
    facts: PdfFacts,
    transport: NonNullable<ReturnType<typeof pdfPlan>["native"]>,
    input: AttachmentContext & { messageId: string },
    signal: AbortSignal,
  ): AttachmentMaterial {
    const item = metadata(file);
    const remote = transport.transport === "file";
    return {
      ...item,
      text: `PDF with ${facts.pages} pages. Cite original page numbers.`,
      media: {
        // Native PDFs consume a page image and extracted text. A handle
        // saves wire bytes, not context. Use the chat estimator's 4 chars/token.
        tokens: 85 * facts.pages + Math.ceil(facts.textCharacters / 4) + 24,
        encodedBytes: remote ? 0 : 4 * Math.ceil(file.sizeBytes / 3),
        async load() {
          if (remote) {
            const value = await providerFile(runtime, input, file, transport, signal);
            return { type: "document", source: { type: "file", provider: "openai", value } };
          }
          const selection = { messageId: input.messageId, attachmentIds: [file.id] };
          const visible = await allowed({ ...input, selections: [selection] });
          if (!visible.get(input.messageId)?.has(file.id))
            throw new Error("PDF is no longer available");
          const bytes = await readMedia(objectStorage, file, signal);
          signal.throwIfAborted();
          return {
            type: "document",
            source: { type: "data", mimeType: "application/pdf", value: bytes.toString("base64") },
            metadata: { filename: "attachment.pdf" },
          };
        },
      },
    };
  }
  function pageImages(
    file: schema.FileRow,
    facts: PdfFacts,
    transport: NonNullable<AttachmentInputs["image"]>,
    input: AttachmentContext & { messageId: string },
    signal: AbortSignal,
  ): NonNullable<AttachmentMaterial["media"]> {
    const text = new Set(facts.textPages);
    const pages = Array.from({ length: facts.pages }, (_, i) => i + 1).filter((n) => !text.has(n));
    const selection = { messageId: input.messageId, attachmentIds: [file.id] };
    async function checkAccess() {
      signal.throwIfAborted();
      const visible = await allowed({ ...input, selections: [selection] });
      if (!visible.get(input.messageId)?.has(file.id))
        throw new Error("PDF is no longer available");
    }
    return {
      kind: "pages",
      // Include a coordinate and an image part per page. Reserve the maximum
      // number of tiles before the first raster is allocated.
      tokens: pages.length * (85 + 170 * Math.ceil(PDF_IMAGE_EDGE / 512) ** 2 + 48),
      encodedBytes: transport === "data" ? pages.length * 4 * Math.ceil(PDF_IMAGE_BYTES / 3) : 0,
      async load() {
        await checkAccess();
        const images = await mapPdfImages(
          pages,
          () => readMedia(objectStorage, file, signal),
          signal,
          async (pageNumber, render) => {
            const source =
              transport === "url"
                ? {
                    type: "url" as const,
                    value: await modelImageUrl(runtime, { ...input, fileId: file.id }, signal, {
                      pageNumber,
                      render,
                    }),
                  }
                : {
                    type: "data" as const,
                    mimeType: "image/webp" as const,
                    value: (await render()).toString("base64"),
                  };
            return { pageNumber, image: { type: "image" as const, source } };
          },
        );
        await checkAccess();
        return images;
      },
    };
  }
  async function materialize(
    files: schema.FileRow[],
    probes: ReadonlyMap<number, Probe>,
    input: AttachmentContext & { messageId: string },
    signal: AbortSignal,
    current = true,
    inlineBudget = INLINE_CHARACTERS,
  ) {
    const audio = files.filter((file) => metadata(file).kind === "audio");
    const media = new Map<number, AttachmentMaterial>();
    const scans = new Map<number, NonNullable<AttachmentMaterial["media"]>>();
    const documents = [];
    const invalid: InvalidAttachment[] = [];
    for (const file of files) {
      const item = metadata(file);
      if (item.kind === "audio") continue;
      const facts = probes.get(file.id)?.facts;
      if (item.kind === "image") {
        media.set(file.id, imageMaterial(file, facts ?? undefined, input, signal));
        continue;
      }
      if (item.kind === "pdf") {
        if (facts?.kind === "pdf") {
          const { native, image } = pdfPlan(file.sizeBytes, facts, input.inputs ?? {});
          if (native) {
            media.set(file.id, pdfMaterial(file, facts, native, input, signal));
            continue;
          }
          if (image) {
            const pages = pageImages(file, facts, image, input, signal);
            if (!facts.textPages.length) {
              // The probe already proved there is no text to extract. A
              // cached scan should not require a second read of the original.
              media.set(file.id, {
                ...item,
                text: "Scanned PDF. Cite original page numbers.",
                media: pages,
              });
              continue;
            }
            scans.set(file.id, pages);
          }
        }
        if (facts?.kind !== "pdf" || !facts.textPages.length) {
          media.set(file.id, {
            ...item,
            text: "This PDF is unavailable for this model on this turn.",
          });
          continue;
        }
      }
      try {
        documents.push(await readDocument(objectStorage, file, signal, inlineBudget));
      } catch (error) {
        if (!(error instanceof DocumentError)) throw error;
        invalid.push({ fileId: file.id, code: error.code });
      }
    }
    rejectInvalid(invalid);
    const audioSpace = audio.length
      ? Math.floor(inlineBudget / (audio.length + documents.length))
      : 0;
    const texts = initialTexts(documents, inlineBudget - audio.length * audioSpace);
    if (!texts) throw overBudget();
    let index = 0;
    const allowance = audio.length
      ? Math.floor(
          (inlineBudget - texts.reduce((sum, text) => sum + text.length, 0)) / audio.length,
        )
      : 0;
    return files.map((file, i): AttachmentMaterial => {
      const item = metadata(file);
      const facts = probes.get(file.id)?.facts;
      const prepared = media.get(file.id);
      if (prepared) return prepared;
      if (item.kind !== "audio")
        return { ...item, text: texts[index++]!, media: scans.get(file.id) };
      const service = runtime.transcription;
      if (!service || facts?.kind !== "audio" || !input.inputs?.transcription)
        return { ...item, text: "Audio unavailable on this turn." };
      const ranges = audioRanges(facts);
      const text =
        "Audio track only. Use readAttachment with startSeconds and endSeconds. Intervals: " +
        ranges.map(timeLabel).join("");
      // A historical directory is free even when every cached interval has expired.
      if (!current) return { ...item, text };
      const characters = allowance - text.length;
      if (characters < 100) throw overBudget();
      return {
        ...item,
        text,
        transcript: {
          characters,
          async load() {
            const segments = await service.read(
              { ...input, fileIndex: i + 1 },
              file.id,
              ranges,
              signal,
            );
            const body =
              "\n" + segments.map((value, j) => timeLabel(ranges[j]!) + value).join("\n");
            return body.length <= characters
              ? body
              : "\nTranscript exceeds inline limits. Query intervals with readAttachment.";
          },
        },
      };
    });
  }
  return {
    fingerprint: (value) => hashToken(authSecret, "agent-message", value),
    async validate(input, signal) {
      const mediaPolicy = await loadAgentMediaPolicy(runtime.settings);
      if (input.attachmentIds.length > mediaPolicy.maxFilesPerMessage) {
        throw overBudget();
      }
      const { rows, probes } = await db.transaction((tx) =>
        submissionFiles(tx, runtime, input, false),
      );
      return documentTokens(
        await materialize(rows, probes, input, signal, true, mediaPolicy.inlineCharacters),
        redactChatText,
      );
    },
    bind: (tx, input) => bindMessageFiles(tx, runtime, input),
    release: releaseMessageFiles,
    async visible(input, previewSignal) {
      const rows = await allowed(input);
      if (
        previewSignal &&
        Array.from(rows.values()).some((files) =>
          Array.from(files.values()).some((file) => metadata(file).kind === "image"),
        )
      )
        return imageViews(runtime, input, rows, previewSignal);
      return new Map(
        Array.from(rows, ([messageId, entries]) => [
          messageId,
          new Map(Array.from(entries, ([fileId, file]) => [fileId, metadata(file)])),
        ]),
      );
    },
    async query(input, signal) {
      const { messageId, query, maxCharacters } = input;
      if (!messageId) {
        await audit(input, { attachmentIds: [query.fileId] }, 403);
        return;
      }
      const selection = { messageId, attachmentIds: [query.fileId] };
      const current = async () =>
        (await allowed({ ...input, selections: [selection] })).get(messageId)?.get(query.fileId);
      const file = await current();
      if (file) {
        const audio = metadata(file).kind === "audio";
        const { startSeconds, endSeconds } = query;
        if (
          metadata(file).kind === "image" ||
          (!audio && (startSeconds !== undefined || endSeconds !== undefined))
        ) {
          await audit(input, selection, 400);
          return {
            text: "",
            location: { status: "invalid", unit: "file", positions: [], complete: false },
          };
        }
        try {
          const result = await (async () => {
            if (!audio) return queryDocument(objectStorage, file, signal, query, maxCharacters);
            const facts = (await fileProbes(db, [file.id])).get(file.id)?.facts;
            if (
              facts?.kind !== "audio" ||
              !runtime.transcription ||
              !input.inputs?.transcription ||
              !input.fileIndex ||
              startSeconds === undefined ||
              endSeconds === undefined ||
              startSeconds >= endSeconds ||
              endSeconds > facts.durationMs / 1000 ||
              query.sheet ||
              query.columns ||
              query.filters ||
              query.view ||
              query.end
            )
              throw new DocumentError();
            const all = audioRanges(facts);
            const ranges = all.filter(
              ({ startMs, endMs }, i) =>
                endMs > startSeconds * 1000 &&
                startMs < endSeconds * 1000 &&
                i + 1 >= (query.position ?? 1),
            );
            const page = attachmentPage("time", query, maxCharacters);
            if (!ranges.length) throw new DocumentError();
            const segments = await runtime.transcription.read(
              { ...input, messageId, fileIndex: input.fileIndex },
              file.id,
              ranges,
              signal,
            );
            for (const [i, value] of segments.entries()) {
              const range = ranges[i]!;
              if (!query.keyword || value.includes(query.keyword))
                page.add(all.indexOf(range) + 1, timeLabel(range) + value);
            }
            page.location.timeRanges = page.location.positions.map(
              (position) => all[position - 1]!,
            );
            return page.finish();
          })();
          signal.throwIfAborted();
          if (await current()) {
            await audit(input, selection, 200);
            return result;
          }
        } catch (error) {
          await audit(input, selection, error instanceof DocumentError ? 400 : 500);
          signal.throwIfAborted();
          if (error instanceof DocumentError)
            return {
              text: "",
              location: { status: "invalid", unit: "file", positions: [], complete: false },
            };
          throw new Error("Document reading failed");
        }
      }
      await audit(input, selection, 403);
    },
    async read(input, signal) {
      const mediaPolicy = await loadAgentMediaPolicy(runtime.settings);
      const rows = await allowed(input);
      const probeIds = new Set<number>();
      for (const files of rows.values()) {
        for (const file of files.values()) if (needsProbe(file.mimeType)) probeIds.add(file.id);
      }
      const probes = await fileProbes(db, [...probeIds]);
      const materials = new Map<string, AttachmentMaterial[]>();
      let remaining = mediaPolicy.inlineCharacters;
      for (const { messageId, attachmentIds } of input.selections.toReversed()) {
        const entries = rows.get(messageId);
        if (!entries) continue;
        const files = attachmentIds.flatMap((id) => entries.get(id) ?? []);
        const documents = await materialize(
          files,
          probes,
          { ...input, messageId },
          signal,
          messageId === input.submittedId,
          mediaPolicy.inlineCharacters,
        );
        const characters = documents.reduce(
          (sum, item) =>
            sum +
            (item.media && item.media.kind !== "pages"
              ? 0
              : item.text.length + (item.transcript?.characters ?? 0)),
          0,
        );
        if (characters > remaining) {
          await audit(input, { messageId, attachmentIds }, 200);
          break;
        }
        remaining -= characters;
        materials.set(messageId, documents);
      }
      // The read can take time. Do not deliver material after a concurrent
      // revocation, even when the object was authorized at the start.
      signal.throwIfAborted();
      const permitted = await allowed(input);
      for (const { messageId, attachmentIds } of input.selections) {
        if (!materials.has(messageId) && rows.has(messageId)) continue;
        const documents =
          materials.get(messageId)?.filter((file) => permitted.get(messageId)?.has(file.fileId)) ??
          [];
        materials.set(messageId, documents);
        await audit(
          input,
          { messageId, attachmentIds },
          documents.length === attachmentIds.length ? 200 : 403,
        );
      }
      return materials;
    },
  };
}
