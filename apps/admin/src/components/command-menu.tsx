import { useRouter } from "@tanstack/react-router";
import { Command } from "cmdk";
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
      } else if (event.key === "Escape") {
        setOpen(false);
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

      {open ? (
        <dialog
          aria-label="全局菜单快捷搜索"
          aria-modal="true"
          className="fixed inset-0 z-50 m-0 flex h-full w-full max-w-none items-start justify-center border-0 bg-transparent px-4 pt-24"
          open
        >
          <button
            aria-label="关闭快捷搜索"
            className="fixed inset-0 bg-black/45 backdrop-blur-xs"
            onClick={() => setOpen(false)}
            tabIndex={-1}
            type="button"
          />
          <div className="relative z-10 w-full max-w-lg overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl">
            <Command label="全局菜单快捷搜索">
              <div className="border-b px-3 py-2.5">
                <Command.Input
                  className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                  placeholder="输入菜单名称或关键词（如：用户、角色、部门）..."
                />
              </div>
              <Command.List className="max-h-72 overflow-y-auto p-2">
                <Command.Empty className="py-8 text-center text-xs text-muted-foreground">
                  未找到匹配的有权菜单
                </Command.Empty>
                {grouped.map(([groupName, groupItems]) => (
                  <Command.Group
                    className="mb-2 last:mb-0"
                    heading={
                      <span className="block px-2 py-1 text-[11px] font-medium text-muted-foreground">
                        {groupName}
                      </span>
                    }
                    key={groupName}
                  >
                    {groupItems.map((item) => (
                      <Command.Item
                        className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-sm aria-selected:bg-primary/10 aria-selected:text-primary"
                        key={item.id}
                        keywords={[...item.keywords]}
                        onSelect={() => handleSelect(item.to)}
                        value={`${item.label} ${item.keywords.join(" ")}`}
                      >
                        <span>{item.label}</span>
                        <span className="font-mono text-xs text-muted-foreground">{item.to}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ))}
              </Command.List>
            </Command>
          </div>
        </dialog>
      ) : null}
    </>
  );
}
