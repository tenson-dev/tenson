import { createFileRoute, Link } from "@tanstack/react-router";

import { appName } from "@/lib/shared";

export const Route = createFileRoute("/404")({
  head: () => ({
    meta: [{ title: `404 — ${appName}` }, { name: "robots", content: "noindex, follow" }],
  }),
  component: NotFoundPage,
});

function NotFoundPage() {
  return (
    <main
      id="main"
      className="wrapper flex flex-1 flex-col items-center justify-center py-24 text-center"
    >
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">Page Not Found</h1>
      <p className="mt-3 max-w-md text-sm text-muted-foreground">
        The documentation page you requested does not exist or may have moved.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link to="/{-$locale}" params={{ locale: undefined }} className="btn primary">
          Back to Home
        </Link>
        <Link to="/{-$locale}/docs/$" params={{ locale: undefined, _splat: "" }} className="btn">
          Browse Docs
        </Link>
      </div>
    </main>
  );
}
