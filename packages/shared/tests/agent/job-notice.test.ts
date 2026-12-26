import { describe, expect, it } from "vitest";

import {
  createNoticeDraftProposal,
  plainTextToRichTextDoc,
  scheduledJobRunProposal,
  updateNoticeDraftProposal,
} from "../../src/agent/job-notice";
import { extractRichTextPlainText, validateAndSanitizeRichTextDoc } from "../../src/rich-text";

describe("agent-job-notice shared contracts", () => {
  it("converts plain text lines into a valid sanitized Tiptap RichTextDoc", () => {
    const doc = plainTextToRichTextDoc("Line one\n\nLine two");
    expect(validateAndSanitizeRichTextDoc(doc)).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Line one" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "Line two" }] },
      ],
    });
    expect(extractRichTextPlainText(doc)).toBe("Line one Line two");
  });

  it("handles blank or CRLF plain text cleanly", () => {
    expect(plainTextToRichTextDoc("  \r\n  ")).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(plainTextToRichTextDoc("Alpha\r\nBeta")).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Alpha" }] },
        { type: "paragraph", content: [{ type: "text", text: "Beta" }] },
      ],
    });
  });

  it("validates scheduledJobRunProposal strictly", () => {
    expect(
      scheduledJobRunProposal.inputSchema.parse({
        jobId: 7,
        jobName: "  Daily cleanup  ",
        jobGroup: "system",
        handlerKey: "cleanup-expired-exports",
        reason: "  Retry after outage  ",
      }),
    ).toEqual({
      jobId: 7,
      jobName: "Daily cleanup",
      jobGroup: "system",
      handlerKey: "cleanup-expired-exports",
      reason: "Retry after outage",
    });

    expect(() =>
      scheduledJobRunProposal.inputSchema.parse({
        jobId: 0,
        jobName: "Cleanup",
      }),
    ).toThrow();
    expect(() =>
      scheduledJobRunProposal.inputSchema.parse({
        jobId: 7,
        jobName: "Cleanup",
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      scheduledJobRunProposal.inputSchema.parse({
        jobId: 7,
        jobName: "Cleanup",
        reason: "x".repeat(201),
      }),
    ).toThrow();
  });

  it("validates createNoticeDraftProposal and defaults noticeType to notice", () => {
    expect(
      createNoticeDraftProposal.inputSchema.parse({
        title: "  Scheduled Maintenance  ",
        content: "  System maintenance tonight.  ",
      }),
    ).toEqual({
      title: "Scheduled Maintenance",
      noticeType: "notice",
      content: "System maintenance tonight.",
    });

    expect(() =>
      createNoticeDraftProposal.inputSchema.parse({
        title: "Test",
        content: "Body",
        status: "published",
      }),
    ).toThrow();
    expect(() =>
      createNoticeDraftProposal.inputSchema.parse({
        title: " ",
        content: "Body",
      }),
    ).toThrow();
  });

  it("validates updateNoticeDraftProposal and requires millisecond ISO expectedUpdatedAt", () => {
    const valid = {
      noticeId: 12,
      expectedUpdatedAt: "2026-01-01T00:00:00.123Z",
      title: "Updated Draft",
      noticeType: "announcement" as const,
      content: "Updated content.",
    };
    expect(updateNoticeDraftProposal.inputSchema.parse(valid)).toEqual(valid);

    expect(() =>
      updateNoticeDraftProposal.inputSchema.parse({
        ...valid,
        expectedUpdatedAt: "2026-01-01T00:00:00Z",
      }),
    ).toThrow();
    expect(() =>
      updateNoticeDraftProposal.inputSchema.parse({
        ...valid,
        status: "published",
      }),
    ).toThrow();
  });
});
