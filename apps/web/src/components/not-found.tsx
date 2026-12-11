import { Link } from "@tanstack/react-router";
import { ArrowLeft, BookOpen } from "lucide-react";

import { useSite } from "@/i18n/site";

export function NotFound() {
  const { labels, base, t } = useSite();
  return (
    <main className="wrapper flex flex-1 flex-col items-center justify-center gap-6 text-center">
      <code className="text-fd-muted-foreground">404 / ROUTE_NOT_FOUND</code>
      <h1 className="text-3xl font-bold">{labels["Page Not Found(404 not found page)"]}</h1>
      <p className="text-fd-muted-foreground">
        {
          labels[
            "The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.(404 not found page)"
          ]
        }
      </p>
      <div className="flex flex-wrap justify-center gap-4">
        <Link className="btn primary" to={base || "/"}>
          <ArrowLeft aria-hidden />
          {labels["Back to Home(404 not found page)"]}
        </Link>
        <Link className="btn" to={base + "/docs"}>
          <BookOpen aria-hidden />
          {t.docs}
        </Link>
      </div>
    </main>
  );
}
