import { createFileRoute } from "@tanstack/react-router";

import { withBasePath } from "@/lib/base-path";
import { absoluteUrl } from "@/lib/shared";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(
          [
            "User-agent: *",
            "Allow: /",
            `Disallow: ${withBasePath("/api/search")}`,
            `Disallow: ${withBasePath("/__tsr/")}`,
            "",
            `Sitemap: ${absoluteUrl(withBasePath("/sitemap.xml"))}`,
            "",
          ].join("\n"),
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        ),
    },
  },
});
