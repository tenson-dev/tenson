import { createFileRoute, Link } from "@tanstack/react-router";
import { buttonVariants } from "@workspace/ui/components/button";
import { useTranslations } from "use-intl";

import { getAdminDocumentTitle } from "../../i18n/document-title";

export const Route = createFileRoute("/_dashboard/403")({
  staticData: { breadcrumb: "shell.forbiddenTitle" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "shell.forbiddenTitle") }],
  }),
  component: ForbiddenPage,
});

function ForbiddenPage() {
  const t = useTranslations("shell");
  return (
    <section className="mx-auto flex min-h-[60vh] w-full flex-col items-start justify-center gap-4 py-6">
      <div className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive">
        {t("forbiddenBadge")}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t("forbiddenTitle")}</h1>
      <p className="max-w-lg text-sm text-muted-foreground">{t("forbiddenDescription")}</p>
      <Link className={buttonVariants({ size: "sm", variant: "outline" })} to="/">
        {t("backToDashboard")}
      </Link>
    </section>
  );
}
