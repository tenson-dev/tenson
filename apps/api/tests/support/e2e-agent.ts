import { EventEmitter, once } from "node:events";
import type { IncomingMessage } from "node:http";

import { fakeText, type FakeResponseStep } from "@workspace/agent/testing";
import { userStatusForm } from "@workspace/shared";
import { z } from "zod";

// The default fake call counter restarts with the API, but approval IDs survive in PostgreSQL.
const call = (name: string, input: unknown) => ({
  toolCalls: [{ id: crypto.randomUUID(), name, input }],
});
const userStatusFormResponseSchema = z.tuple([
  z.object({ form: z.literal(userStatusForm.id), response: userStatusForm.responseSchema }),
]);
const parse = (text: unknown): unknown => JSON.parse(z.string().parse(text));

// Derive each step from this thread's transcript, not a global test/turn counter.
export function createE2EAgent() {
  const adapter = fakeText();
  const replays = new EventEmitter();
  const respond: FakeResponseStep = async ({ request }) => {
    adapter.appendResponses([respond]);
    const messages = request.messages;
    const start = messages.findLastIndex((m) => m.role === "user");
    const content = messages[start]?.content;
    const prompt = Array.isArray(content)
      ? content.flatMap((part) => (part.type === "text" ? [part.content] : [])).join("\n")
      : z.string().parse(content);
    if (prompt.startsWith("核对录音")) {
      if (prompt.match(/E2E-AUDIO-VERIFIED/g)?.length !== 10 || !prompt.includes("[540s–600s]"))
        throw new Error("Incomplete recording");
      return { text: "已核对十段录音" };
    }
    if (prompt === "复核第 66 秒") {
      const result = messages.slice(start + 1).find((item) => item.role === "tool");
      if (!result) {
        const source = messages.findLast(
          (item) =>
            item.role === "user" &&
            typeof item.content === "string" &&
            item.content.includes("review.wav"),
        );
        const text = z.string().parse(source?.content);
        if (text.includes("E2E-AUDIO-VERIFIED")) throw new Error("Unexpected whole recording");
        const { fileId } = z
          .object({ fileId: z.int().positive() })
          .parse(parse(text.split("\n").find((line) => line.includes("review.wav"))));
        return call("readAttachment", { fileId, startSeconds: 65, endSeconds: 67 });
      }
      const text = z.string().parse(result.content);
      if (text.match(/E2E-AUDIO-VERIFIED/g)?.length !== 1 || !text.includes("[60s–120s]"))
        throw new Error("Unexpected segment");
      return { text: "已核实指定的发言" };
    }
    if (prompt.startsWith("核对图片与报价")) {
      const parts = z
        .array(
          z.discriminatedUnion("type", [
            z.object({ type: z.literal("text"), content: z.string() }),
            z.object({
              type: z.literal("image"),
              source: z.object({
                type: z.literal("data"),
                mimeType: z.literal("image/webp"),
                value: z.string().startsWith("UklGR"),
              }),
            }),
          ]),
        )
        .parse(content);
      if (
        parts.map((part) => part.type).join(",") !== "text,image,text,image,text,image" ||
        !/核对图片与报价[\s\S]*COLLEAGUE-QUOTE[\s\S]*business.png[\s\S]*capture.png[\s\S]*motion.gif[\s\S]*first frame/.test(
          prompt,
        )
      )
        throw new Error("Expected the selected document and three ordered processed images");
      return { text: "报价与三张处理图顺序一致" };
    }
    if (prompt === "继续核对图片") {
      if (!messages.some((item) => item.role === "user" && Array.isArray(item.content)))
        throw new Error("Missing image history");
      return { text: "已复核上一轮图片" };
    }
    if (prompt.startsWith("核对混合原件")) {
      if (
        !/STANDALONE-DOC[\s\S]*BUSINESS-DOC[\s\S]*PRIOR-DOC[\s\S]*LOCAL-DOC/.test(prompt) ||
        prompt.includes("RETIRED-DOC") ||
        JSON.stringify(messages).includes("历史材料")
      )
        throw new Error("The current selection must stay ordered and isolated");
      return { text: "四份原件顺序正确" };
    }
    if (prompt.startsWith("核对 PDF 第三页") || prompt === "复核 PDF 第一页") {
      const position = prompt.includes("第三页") ? 3 : 1;
      const result = messages.slice(start + 1).find((item) => item.role === "tool");
      if (!result) {
        const source = messages.findLast(
          (item) =>
            item.role === "user" &&
            Array.isArray(item.content) &&
            item.content.some(
              (part) => part.type === "text" && part.content.includes('"kind":"pdf"'),
            ),
        )?.content;
        if (!Array.isArray(source)) throw new Error("Expected a mixed PDF");
        const text = source
          .flatMap((part) => (part.type === "text" ? [part.content] : []))
          .join("\n");
        if (
          !text.includes('"page":2,"source":"pageImage"') ||
          source.filter((part) => part.type === "image").length !== 1
        )
          throw new Error("Missing page image");
        const { fileId } = z
          .object({ fileId: z.int().positive() })
          .parse(parse(text.split("\n").find((line) => line.includes('"kind":"pdf"'))));
        return call("readAttachment", { fileId, position, end: position });
      }
      const content = z.string().parse(result.content);
      if (!content.includes("REPORT-PAGE-" + position)) throw new Error("Missing PDF page");
      return { text: position === 3 ? "已核对第三页" : "已复核第一页" };
    }
    if (prompt.startsWith("检查样本外的报价") || prompt.startsWith("再看下一行报价")) {
      const position = prompt.startsWith("检查样本外的报价") ? 113 : 114;
      const result = messages.slice(start + 1).find((item) => item.role === "tool");
      if (!result) {
        const overview = messages.findLast(
          (item) =>
            item.role === "user" &&
            typeof item.content === "string" &&
            item.content.includes("quotes.csv"),
        );
        const text = z.string().parse(overview?.content);
        if (!text.includes("type Quote = { sku: string }")) throw new Error("Missing text source");
        if (text.includes("SKU-113") || text.includes("报价待核"))
          throw new Error("Full table in sample");
        const { fileId } = z
          .object({ fileId: z.int().positive() })
          .parse(parse(text.split("\n").find((line) => line.includes("quotes.csv"))));
        return call("readAttachment", {
          fileId,
          position,
          end: position,
          columns: ["编号", "单价"],
        });
      }
      const excerpt = z.string().parse(result.content);
      if (
        !excerpt.includes(`SKU-${position}`) ||
        !excerpt.includes(position === 113 ? "报价待核" : "常规")
      )
        throw new Error("Missing quoted row");
      return { text: position === 113 ? "已查到待核报价" : "下一行报价正常" };
    }
    if (prompt.startsWith("核对附件批次")) {
      if (!prompt.includes("BATCH-ASH") || !prompt.includes("BATCH-ELM"))
        throw new Error("Both originals are required");
      return { text: "已核对两个批次" };
    }
    if (prompt === "再确认上一条记录") {
      if (!JSON.stringify(messages).includes("BATCH-ELM"))
        throw new Error("Previous material is missing");
      return { text: "已再次核对" };
    }
    const department = /导出 Excel，部门编号 (\d+)$/.exec(prompt);
    if (department) {
      const filters = { deptId: Number(department[1]) };
      const results = messages.slice(start + 1).filter((m) => m.role === "tool");
      if (!results.length) return call("load_skill", { name: "dept-audit-export" });
      z.object({ skill: z.literal("dept-audit-export") }).parse(parse(results[0]!.content));
      if (!request.tools?.some((tool) => tool.name === "countBannedUsers")) {
        return call("__lazy__tool__discovery__", {
          toolNames: ["countBannedUsers", "exportBannedUsers"],
        });
      }
      if (results.length <= 2) return call("countBannedUsers", filters);
      const { count } = z.object({ count: z.int() }).parse(parse(results[2]!.content));
      if (results.length === 3) return call("exportBannedUsers", filters);
      z.object({ accepted: z.literal(true) }).parse(parse(results[3]!.content));
      // Hold the final answer until the browser reconnects. The export card must stream
      // before completion; a buffered proxy or a missing replay cannot pass this test.
      const signal = AbortSignal.any([request.request!.signal!, AbortSignal.timeout(30_000)]);
      await once(replays, `replay:${request.runId}`, { signal });
      return { text: `部门合规报告：已查到 ${count} 人` };
    }
    const username = /^处理异常用户 @(e2e_\w+)$/.exec(prompt)?.[1];
    if (username) return call("requestUserStatus", { name: username });
    const [{ response }] = userStatusFormResponseSchema.parse(parse(prompt));
    const { users } = userStatusForm.payloadSchema.parse(parse(messages[start - 1]?.content));
    // The validated form owns the selected id. Persisted tool text can mask digit runs in UUIDs.
    if (users.length !== 1) throw new Error("Expected one exact User match");
    return call("updateUserStatus", {
      username: users[0]!.username,
      ...response,
      banReason: "E2E review",
    });
  };
  adapter.setResponses([respond]);
  return {
    adapter,
    observeReplay: (request: IncomingMessage) => {
      if (request.method !== "GET") return;
      const url = URL.parse(request.url!, "http://localhost");
      const runId = url?.searchParams.get("runId");
      if (url?.pathname === "/api/agents/copilot/chat" && runId) replays.emit(`replay:${runId}`);
    },
  };
}
