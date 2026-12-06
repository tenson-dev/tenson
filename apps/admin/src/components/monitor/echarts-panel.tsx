import { BarChart, GaugeChart } from "echarts/charts";
import { GridComponent, TitleComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";

echarts.use([
  GaugeChart,
  BarChart,
  TooltipComponent,
  GridComponent,
  TitleComponent,
  CanvasRenderer,
]);

export interface EChartsInstanceLike {
  setOption: (option: EChartsCoreOption, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
}

export type EChartsInitFn = (container: HTMLElement) => EChartsInstanceLike;

export interface ResizeObserverLike {
  observe: (target: Element) => void;
  disconnect: () => void;
}

export interface EChartsPanelProps {
  option: EChartsCoreOption;
  className?: string;
  height?: number;
  ariaLabel?: string;
  /** Optional factory seam for unit testing chart lifecycle without canvas. */
  initChart?: EChartsInitFn;
}

const defaultInitChart: EChartsInitFn = (container) =>
  echarts.init(container) as unknown as EChartsType;

/**
 * Pure lifecycle controller for binding an ECharts instance to a DOM container with automatic
 * `ResizeObserver` resizing and guaranteed `dispose()` cleanup.
 */
export function mountEChartsInstance(
  el: HTMLElement,
  options: {
    initChart?: EChartsInitFn;
    createResizeObserver?: (onResize: () => void) => ResizeObserverLike | null;
    addWindowResize?: (handler: () => void) => () => void;
  } = {},
): { chart: EChartsInstanceLike; cleanup: () => void } {
  const initChart = options.initChart ?? defaultInitChart;
  const chart = initChart(el);

  const handleResize = () => {
    chart.resize();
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

  let disposed = false;
  return {
    chart,
    cleanup: () => {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      removeWindowResize?.();
      chart.dispose();
    },
  };
}

/**
 * Client-safe, responsive ECharts container with `ResizeObserver` resizing and strict `dispose()`
 * cleanup on unmount. Never touches browser APIs during SSR.
 */
export function EChartsPanel({
  option,
  className,
  height = 240,
  ariaLabel,
  initChart = defaultInitChart,
}: EChartsPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsInstanceLike | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") {
      return;
    }

    const mounted = mountEChartsInstance(el, { initChart });
    instanceRef.current = mounted.chart;

    return () => {
      mounted.cleanup();
      instanceRef.current = null;
    };
  }, [initChart]);

  useEffect(() => {
    instanceRef.current?.setOption(option, true);
  }, [option]);

  return (
    <div
      aria-label={ariaLabel}
      className={className}
      ref={containerRef}
      role={ariaLabel ? "img" : undefined}
      style={{ height: `${height}px`, width: "100%" }}
    />
  );
}
