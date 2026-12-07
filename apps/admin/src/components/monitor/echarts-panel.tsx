import { usePreference } from "@ui-sdk/react/preferences";
import {
  Chart,
  type ChartProps,
  type EChartsCoreOption,
  type EChartsInitFn,
  type EChartsInstanceLike,
  mountEChartsInstance,
  type ResizeObserverLike,
} from "@workspace/ui/components/chart";

import { useAdminColorScheme } from "../../lib/color-scheme";

export {
  mountEChartsInstance,
  type EChartsCoreOption,
  type EChartsInitFn,
  type EChartsInstanceLike,
  type ResizeObserverLike,
};

export type EChartsPanelProps = Omit<ChartProps, "theme">;

/**
 * Admin theme-aware ECharts panel that binds `useAdminColorScheme()` onto `@workspace/ui/components/chart`.
 * Renders an empty SSR-safe placeholder until the client resolves the active color scheme.
 */
export function EChartsPanel({ className, height = 240, ariaLabel, ...props }: EChartsPanelProps) {
  const { resolved } = usePreference(useAdminColorScheme());

  if (resolved === "unknown") {
    const resolvedHeight = typeof height === "number" ? `${height}px` : height;
    return (
      <div
        aria-label={ariaLabel}
        className={className}
        data-slot="chart"
        role={ariaLabel ? "img" : undefined}
        style={{ height: resolvedHeight, width: "100%" }}
      />
    );
  }

  return (
    <Chart
      ariaLabel={ariaLabel}
      className={className}
      height={height}
      theme={resolved === "dark" ? "dark" : "light"}
      {...props}
    />
  );
}
