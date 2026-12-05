import { createFileRoute } from "@tanstack/react-router";

import { serveLlmsDocument } from "@/lib/source";

export const Route = createFileRoute("/docs/{$}.md")({
  server: {
    handlers: {
      GET: ({ request }) => serveLlmsDocument(request),
    },
  },
});
