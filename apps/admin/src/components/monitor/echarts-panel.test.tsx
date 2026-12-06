import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { type EChartsInstanceLike, EChartsPanel, mountEChartsInstance } from "./echarts-panel";

describe("EChartsPanel SSR safety and responsive lifecycle", () => {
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

  it("initializes, handles ResizeObserver resize events, and disposes idempotently on cleanup", () => {
    const setOption = vi.fn();
    const resize = vi.fn();
    const dispose = vi.fn();
    const fakeChart: EChartsInstanceLike = { setOption, resize, dispose };
    const initChart = vi.fn(() => fakeChart);

    const resizeHandlers: Array<() => void> = [];
    const observe = vi.fn();
    const disconnect = vi.fn();

    const fakeEl = {} as HTMLElement;
    const mounted = mountEChartsInstance(fakeEl, {
      initChart,
      createResizeObserver: (onResize) => {
        resizeHandlers.push(onResize);
        return { observe, disconnect };
      },
    });

    expect(initChart).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(fakeEl);

    mounted.chart.setOption({ series: [{ type: "gauge", data: [{ value: 65 }] }] }, true);
    expect(setOption).toHaveBeenCalledTimes(1);

    expect(resizeHandlers).toHaveLength(1);
    resizeHandlers[0]!();
    expect(resize).toHaveBeenCalledTimes(1);

    mounted.cleanup();
    mounted.cleanup();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
