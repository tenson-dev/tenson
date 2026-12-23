import type { schema } from "@tenson/db";
import { format as formatContentDisposition } from "content-disposition";
import { zipSync } from "fflate";

export function exportSkill(
  slug: string,
  files: readonly Pick<typeof schema.agentSkillFiles.$inferSelect, "path" | "content">[],
) {
  const entries = Object.fromEntries(files.map(({ path, content }) => [path, content]));
  // ZIP stores local calendar fields starting in 1980. Fixed entry times keep repeated downloads byte-identical.
  const archive = zipSync(entries, { mtime: new Date(1980, 0, 1) });
  return new Response(archive, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": formatContentDisposition(
        { type: "attachment", parameters: { filename: slug + ".zip" } },
        { multipart: true },
      ),
    },
  });
}
