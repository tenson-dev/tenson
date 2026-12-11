import { createFileRoute } from "@tanstack/react-router";

import { serveLlmsDocument } from "@/lib/source";

export const Route = createFileRoute("/{-$locale}/llms.txt")({
  server: {
    handlers: {
      GET: ({ request }) => serveLlmsDocument(request),
    },
  },
});
