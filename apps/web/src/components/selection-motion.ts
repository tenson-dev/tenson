import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

// Measure the actual controls because translations, font loading and wrapping all change the track.
export function useSelectionTrack<T extends HTMLElement>(selection: string | number | boolean) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const group = ref.current!;
    const selected = group.querySelector<HTMLElement>(
      ':scope > :is([aria-current="page"], [aria-pressed="true"])',
    );
    if (!selected) {
      group.removeAttribute("data-track");
      return;
    }

    const position = () => {
      group.style.setProperty("--track-x", selected.offsetLeft + "px");
      group.style.setProperty("--track-y", selected.offsetTop + "px");
      group.style.setProperty("--track-w", selected.offsetWidth + "px");
      group.style.setProperty("--track-h", selected.offsetHeight + "px");
    };
    position();
    group.setAttribute("data-track", "");
    const observer = new ResizeObserver(position);
    observer.observe(group);
    for (const child of group.children) observer.observe(child);
    return () => observer.disconnect();
  }, [selection]);
  return ref;
}

export function useSwitchPanel<T>(initial: T) {
  const [current, setCurrent] = useState(initial);
  const panel = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation | null>(null);

  function select(next: T) {
    if (next === current) return;
    const element = panel.current!;
    // A second click starts from the visible height, even midway through the previous switch.
    const height = element.getBoundingClientRect().height;
    motion.current?.cancel();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setCurrent(next);
      return;
    }
    flushSync(() => setCurrent(next));
    const target = element.getBoundingClientRect().height;
    motion.current = element.animate(
      [
        { height: height + "px", opacity: 0.35, translate: "0 5px", overflow: "clip" },
        { height: target + "px", opacity: 1, translate: "0 0", overflow: "clip" },
      ],
      { duration: 200, easing: "ease-out" },
    );
  }

  return [current, select, panel] as const;
}
