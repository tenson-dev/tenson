import { createFileRoute } from "@tanstack/react-router";

import { serveLlmsDocument } from "@/lib/source";

export const Route = createFileRoute("/{-$locale}/docs/{$}.md")({
  server: {
    handlers: {
      GET: ({ request }) => serveLlmsDocument(request),
    },
  },
});
