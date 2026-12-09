"use client";

import { cn } from "cn";
import { BarChart, GaugeChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GaugeChart,
  TooltipComponent,
  GridComponent,
  TitleComponent,
  LegendComponent,
  CanvasRenderer,
]);

export type ChartTheme = "light" | "dark";

export interface EChartsInstanceLike {
  setOption: (option: EChartsCoreOption, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
}

export type EChartsInitFn = (container: HTMLElement, theme?: "dark") => EChartsInstanceLike;

export interface ResizeObserverLike {
  observe: (target: Element) => void;
  disconnect: () => void;
}

export interface ChartProps {
  option: EChartsCoreOption;
  theme?: ChartTheme;
  className?: string;
  height?: number | string;
  ariaLabel?: string;
  /** Optional factory seam for unit testing chart lifecycle without canvas. */
  initChart?: EChartsInitFn;
}

const defaultInitChart: EChartsInitFn = (container, theme) =>
  echarts.init(container, theme) as unknown as EChartsType;

/**
 * Pure lifecycle controller binding an ECharts instance to a DOM container with automatic
 * `ResizeObserver` resizing (rAF-coalesced in browsers) and idempotent `dispose()` cleanup.
 */
export function mountEChartsInstance(
  el: HTMLElement,
  options: {
    theme?: "dark";
    initialOption?: EChartsCoreOption;
    initChart?: EChartsInitFn;
    createResizeObserver?: (onResize: () => void) => ResizeObserverLike | null;
    addWindowResize?: (handler: () => void) => () => void;
  } = {},
): { chart: EChartsInstanceLike; cleanup: () => void } {
  const initChart = options.initChart ?? defaultInitChart;
  const chart = initChart(el, options.theme);

  if (options.initialOption) {
    chart.setOption({ backgroundColor: "transparent", ...options.initialOption }, true);
  }

  let disposed = false;
  let rafId: number | null = null;
  const useRaf =
    options.createResizeObserver === undefined &&
    options.addWindowResize === undefined &&
    typeof requestAnimationFrame === "function" &&
    typeof cancelAnimationFrame === "function";

  const handleResize = () => {
    if (disposed) return;
    if (!useRaf) {
      chart.resize();
      return;
    }
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!disposed) {
        chart.resize();
      }
    });
  };

  const observer =
    options.createResizeObserver !== undefined
      ? options.createResizeObserver(handleResize)
      : typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(handleResize)
        : null;

  let removeWindowResize: (() => void) | null = null;
  if (observer) {
    observer.observe(el);
  } else if (options.addWindowResize) {
    removeWindowResize = options.addWindowResize(handleResize);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", handleResize);
    removeWindowResize = () => window.removeEventListener("resize", handleResize);
  }

  return {
    chart,
    cleanup: () => {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      observer?.disconnect();
      removeWindowResize?.();
      chart.dispose();
    },
  };
}

/**
 * Client-safe, theme-aware responsive ECharts primitive with `ResizeObserver` resizing and strict
 * `dispose()` cleanup on unmount. Never touches browser APIs during SSR.
 */
export function Chart({
  option,
  theme = "light",
  className,
  height = 240,
  ariaLabel,
  initChart = defaultInitChart,
}: ChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsInstanceLike | null>(null);
  const optionRef = useRef<EChartsCoreOption>(option);
  const didMountWithOptionRef = useRef(false);

  useEffect(() => {
    optionRef.current = option;
  }, [option]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const mounted = mountEChartsInstance(el, {
      theme: theme === "dark" ? "dark" : undefined,
      initialOption: optionRef.current,
      initChart,
    });
    instanceRef.current = mounted.chart;
    didMountWithOptionRef.current = true;

    return () => {
      mounted.cleanup();
      instanceRef.current = null;
      didMountWithOptionRef.current = false;
    };
  }, [initChart, theme]);

  useEffect(() => {
    if (didMountWithOptionRef.current) {
      didMountWithOptionRef.current = false;
      return;
    }
    instanceRef.current?.setOption({ backgroundColor: "transparent", ...option }, true);
  }, [option]);

  const resolvedHeight = typeof height === "number" ? `${height}px` : height;

  return (
    <div
      aria-label={ariaLabel}
      className={cn("w-full", className)}
      data-slot="chart"
      ref={containerRef}
      role={ariaLabel ? "img" : undefined}
      style={{ height: resolvedHeight, width: "100%" }}
    />
  );
}

export { echarts };
export type { EChartsCoreOption, EChartsType };
