import { User02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ColorSchemeValue } from "@ui-sdk/core";
import { usePreference } from "@ui-sdk/react/preferences";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { toast } from "@workspace/ui/components/toast";
import { useTranslations } from "use-intl";

import { useAdminColorScheme } from "../lib/color-scheme";
import { LocaleMenuOptions } from "./locale-menu";

const COLOR_SCHEME_OPTIONS = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
] as const;

interface UserMenuProps {
  name: string;
  email: string;
  userId: string;
  departmentName: string | null;
  roleLabel: string;
  signingOut: boolean;
  onSignOut: () => Promise<void>;
}

export function UserMenu({
  name,
  email,
  userId,
  departmentName,
  roleLabel,
  signingOut,
  onSignOut,
}: UserMenuProps) {
  const t = useTranslations("preferences");
  const colorScheme = useAdminColorScheme();
  const { value } = usePreference(colorScheme);

  const handleCopyUserId = async () => {
    try {
      await navigator.clipboard.writeText(userId);
      toast.success("已复制用户 ID");
    } catch {
      toast.error("复制用户 ID 失败，请重试");
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button aria-label="用户菜单" size="icon-sm" type="button" variant="ghost" />}
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={User02Icon} strokeWidth={2} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-(--available-width) min-w-0">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="space-y-0.5 wrap-anywhere">
            <span className="block text-sm font-medium text-foreground">{name}</span>
            <span className="block">{email}</span>
            <span className="mt-2 block space-y-0.5">
              {departmentName ? <span className="block">部门：{departmentName}</span> : null}
              <span className="block">角色：{roleLabel}</span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/account" />}>
            <HugeiconsIcon aria-hidden icon={User02Icon} strokeWidth={2} />
            个人中心
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>外观</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup<ColorSchemeValue>
                onValueChange={(next) => colorScheme.set(next)}
                value={value}
              >
                {COLOR_SCHEME_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem key={option.value} value={option.value}>
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("language")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <LocaleMenuOptions />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={handleCopyUserId}>复制用户 ID</DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* 保留菜单以显示退出进度，失败后可以直接重试。 */}
          <DropdownMenuItem
            closeOnSelect={false}
            disabled={signingOut}
            onSelect={onSignOut}
            variant="destructive"
          >
            {signingOut ? "退出中…" : "退出登录"}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
