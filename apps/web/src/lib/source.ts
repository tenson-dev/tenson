import { llms, loader } from "fumadocs-core/source";
import { lucideIconsPlugin } from "fumadocs-core/source/lucide-icons";
import { pageSchema } from "fumadocs-core/source/schema";
import { slugsFromData, slugsPlugin } from "fumadocs-core/source/slugs";
import { statusBadgesPlugin } from "fumadocs-core/source/status-badges";
import { defineDocs } from "fumadocs-mdx/macro";
import { createElement } from "react";
import { z } from "zod";

import { docsRoute } from "./shared";

const docStatusSchema = z.enum(["new", "updated", "beta", "deprecated"]);
type DocStatus = z.infer<typeof docStatusSchema>;

const STATUS_BADGE_STYLES: Record<DocStatus, { label: string; className: string }> = {
  new: {
    label: "NEW",
    className:
      "ml-auto shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-emerald-700 dark:text-emerald-300",
  },
  updated: {
    label: "更新",
    className:
      "ml-auto shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-sky-700 dark:text-sky-300",
  },
  beta: {
    label: "BETA",
    className:
      "ml-auto shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-amber-700 dark:text-amber-300",
  },
  deprecated: {
    label: "废弃",
    className:
      "ml-auto shrink-0 whitespace-nowrap rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-rose-700 dark:text-rose-300",
  },
};

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    async: true,
    schema: pageSchema.extend({
      slug: z.string().optional(),
      status: docStatusSchema.optional(),
    }),
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
});

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
  plugins: [
    slugsPlugin(slugsFromData()),
    lucideIconsPlugin(),
    statusBadgesPlugin({
      renderBadge(status) {
        const badge = STATUS_BADGE_STYLES[status as DocStatus];
        return createElement(
          "span",
          {
            "data-status": status,
            className:
              badge?.className ??
              "ml-auto shrink-0 whitespace-nowrap rounded-full bg-fd-muted px-1.5 py-0.5 text-[10px] leading-none font-semibold text-fd-muted-foreground",
          },
          badge?.label ?? status,
        );
      },
    }),
  ],
});

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText("processed")}`,
});

export async function serveLlmsDocument(request: Request): Promise<Response> {
  return (
    (await docsLlms.serve(new URL(request.url).pathname)) ?? new Response(null, { status: 404 })
  );
}
