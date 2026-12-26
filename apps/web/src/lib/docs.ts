import { pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { z } from "zod";

const docStatusSchema = z.enum(["new", "updated", "beta", "deprecated"]);
export type DocStatus = z.infer<typeof docStatusSchema>;

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    async: true,
    schema: pageSchema.extend({
      lastModified: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
      slug: z.string().optional(),
      status: docStatusSchema.optional(),
    }),
    postprocess: {
      includeProcessedMarkdown: {
        output: "string",
        headingIds: false,
        filterElement(node) {
          if (
            node.type === "mdxJsxFlowElement" &&
            node.name &&
            [
              "Callout",
              "Steps",
              "Step",
              "Cards",
              "Requirements",
              "Topology",
              "Tabs",
              "Accordions",
              "Files",
              "TypeTable",
            ].includes(node.name)
          ) {
            return "children-only";
          }
          return true;
        },
      },
    },
  },
});
