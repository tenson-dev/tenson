import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_auth")({
  component: AuthLayout,
});

function AuthLayout() {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted/30 px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-1.5 text-center">
          <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
            TanStack Admin
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">管理后台登录</h1>
          <p className="text-sm text-muted-foreground">请使用管理员分配的用户名和密码登录系统</p>
        </div>
        <Outlet />
      </div>
    </div>
  );
}
