import { useRouter } from "@tanstack/react-router";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@workspace/ui/components/command";
import { useEffect, useMemo, useState } from "react";

import { useAuthz } from "../lib/authz";
import { ADMIN_MENU_TREE, type AdminRoutePath, flattenAuthorizedMenus } from "../lib/menu";

export function CommandMenu() {
  const authz = useAuthz();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const items = useMemo(() => flattenAuthorizedMenus(ADMIN_MENU_TREE, authz), [authz]);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof items>();
    for (const item of items) {
      const list = map.get(item.group);
      if (list) {
        list.push(item);
      } else {
        map.set(item.group, [item]);
      }
    }
    return Array.from(map.entries());
  }, [items]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSelect = (to: AdminRoutePath) => {
    setOpen(false);
    void router.navigate({ to });
  };

  return (
    <>
      <button
        className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        onClick={() => setOpen(true)}
        type="button"
      >
        <span>快捷搜索菜单...</span>
        <kbd className="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
      </button>

      <CommandDialog
        description="搜索并跳转至当前有权访问的后台页面"
        onOpenChange={setOpen}
        open={open}
        title="全局菜单快捷搜索"
      >
        <Command>
          <CommandInput placeholder="输入菜单名称或关键词（如：用户、角色、部门）..." />
          <CommandList>
            {grouped.map(([groupName, groupItems]) => (
              <CommandGroup heading={groupName} key={groupName}>
                {groupItems.map((item) => (
                  <CommandItem
                    key={item.id}
                    keywords={[item.to, ...item.keywords]}
                    label={item.label}
                    onSelect={() => handleSelect(item.to)}
                    value={item.id}
                  >
                    <span>{item.label}</span>
                    <CommandShortcut className="font-mono tracking-normal">
                      {item.to}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          <CommandEmpty>未找到匹配的有权菜单</CommandEmpty>
        </Command>
      </CommandDialog>
    </>
  );
}
