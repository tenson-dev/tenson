import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  type EChartsInstanceLike,
  EChartsPanel,
  mountEChartsInstance,
  resolveServerRefreshInterval,
  SERVER_REFRESH_INTERVAL_OPTIONS,
} from "./echarts-panel";

describe("EChartsPanel SSR safety, theme-aware lifecycle & auto-refresh interval controls", () => {
  it("renders cleanly under SSR without touching browser canvas or ResizeObserver APIs", () => {
    const initChart = vi.fn();
    const html = renderToStaticMarkup(
      <EChartsPanel
        ariaLabel="宿主机 CPU 使用率仪表盘"
        height={220}
        initChart={initChart}
        option={{ series: [{ type: "gauge", data: [{ value: 42 }] }] }}
      />,
    );

    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="宿主机 CPU 使用率仪表盘"');
    expect(html).toContain("height:220px");
    expect(initChart).not.toHaveBeenCalled();
  });

  it("initializes with theme and initialOption, resizes via ResizeObserver, and disposes idempotently", () => {
    const setOption = vi.fn();
    const resize = vi.fn();
    const dispose = vi.fn();
    const fakeChart: EChartsInstanceLike = { setOption, resize, dispose };
    const initChart = vi.fn(() => fakeChart);

    const resizeHandlers: Array<() => void> = [];
    const observe = vi.fn();
    const disconnect = vi.fn();

    const fakeEl = {} as HTMLElement;
    const initialOption = { series: [{ type: "gauge", data: [{ value: 65 }] }] };
    const mounted = mountEChartsInstance(fakeEl, {
      theme: "dark",
      initialOption,
      initChart,
      createResizeObserver: (onResize) => {
        resizeHandlers.push(onResize);
        return { observe, disconnect };
      },
    });

    expect(initChart).toHaveBeenCalledWith(fakeEl, "dark");
    expect(setOption).toHaveBeenCalledWith(
      { backgroundColor: "transparent", ...initialOption },
      true,
    );
    expect(observe).toHaveBeenCalledWith(fakeEl);

    expect(resizeHandlers).toHaveLength(1);
    resizeHandlers[0]!();
    expect(resize).toHaveBeenCalledTimes(1);

    mounted.cleanup();
    mounted.cleanup();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("maps controllable auto-refresh interval options cleanly to TanStack Query refetchInterval", () => {
    expect(SERVER_REFRESH_INTERVAL_OPTIONS.map((o) => o.value)).toEqual([0, 5_000, 10_000, 30_000]);
    expect(resolveServerRefreshInterval(0)).toBe(false);
    expect(resolveServerRefreshInterval(5_000)).toBe(5_000);
    expect(resolveServerRefreshInterval(10_000)).toBe(10_000);
    expect(resolveServerRefreshInterval(30_000)).toBe(30_000);
    expect(resolveServerRefreshInterval(999)).toBe(false);
    expect(resolveServerRefreshInterval(-1)).toBe(false);
  });
});
