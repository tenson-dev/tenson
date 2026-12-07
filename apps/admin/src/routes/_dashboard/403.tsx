import { createFileRoute, Link } from "@tanstack/react-router";
import { buttonVariants } from "@workspace/ui/components/button";

export const Route = createFileRoute("/_dashboard/403")({
  component: ForbiddenPage,
});

function ForbiddenPage() {
  return (
    <section className="mx-auto flex min-h-[60vh] w-full flex-col items-start justify-center gap-4 py-6">
      <div className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive">
        403 FORBIDDEN
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">暂无访问权限</h1>
      <p className="max-w-lg text-sm text-muted-foreground">
        您当前的角色未被授予访问该页面的权限，如需开通请联系系统管理员。
      </p>
      <Link className={buttonVariants({ size: "sm", variant: "outline" })} to="/">
        返回工作台
      </Link>
    </section>
  );
}
