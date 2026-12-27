"use client";

import * as React from "react";

import { cascadeSelectDevelopment, warnCascadeSelectOnce } from "./tree";

export function useVirtualization({
  levelKey,
  virtualize,
  virtualizeThreshold,
  open,
  inline,
  itemCount,
}: {
  levelKey: string;
  virtualize?: boolean;
  virtualizeThreshold: number;
  open: boolean;
  inline?: boolean;
  itemCount: number;
}) {
  // A COUNT: columns mounts one per column, and StrictMode remounts effects.
  const [virtualRenderers, setVirtualRenderers] = React.useState(0);

  const registerVirtualRenderer = React.useCallback(() => {
    setVirtualRenderers((count) => count + 1);
    return () => setVirtualRenderers((count) => Math.max(0, count - 1));
  }, []);

  const hasVirtualRenderer = virtualRenderers > 0;
  const wantsVirtual = virtualize ?? itemCount >= virtualizeThreshold;

  // LATCHED per level: otherwise a query narrowing a 5,000 row level past the
  // threshold tears the virtualizer down and rebuilds it on backspace, losing
  // every measurement. State, not a ref, like `swap`.
  const [virtualLatch, setVirtualLatch] = React.useState({
    key: levelKey,
    on: false,
  });

  const virtualized =
    hasVirtualRenderer &&
    (virtualLatch.key === levelKey ? virtualLatch.on || wantsVirtual : wantsVirtual);

  if (!hasVirtualRenderer) {
    // Nothing is windowing, so nothing may stay latched.
    if (virtualLatch.on || virtualLatch.key !== levelKey) {
      setVirtualLatch({ key: levelKey, on: false });
    }
  } else if (virtualLatch.key !== levelKey) {
    setVirtualLatch({ key: levelKey, on: virtualized });
  } else if (virtualized && !virtualLatch.on) {
    setVirtualLatch({ key: levelKey, on: true });
  }

  React.useEffect(() => {
    if (!cascadeSelectDevelopment) return undefined;
    if ((!open && !inline) || virtualize !== true || hasVirtualRenderer) return undefined;
    // Deferred a tick: the renderer registers from a layout effect, so a
    // synchronous check would report every correctly wired cascade-select.
    const timeout = setTimeout(() => {
      warnCascadeSelectOnce(
        "missing-virtual-renderer",
        "`virtualize` is true but no windowing renderer is mounted. " +
          "Render <CascadeSelectVirtualItems /> inside <CascadeSelectList>, or " +
          "<CascadeSelectVirtualColumn /> through the <CascadeSelectColumns> slot.",
      );
    }, 0);
    return () => clearTimeout(timeout);
  }, [open, inline, virtualize, hasVirtualRenderer]);

  return { virtualized, registerVirtualRenderer };
}
