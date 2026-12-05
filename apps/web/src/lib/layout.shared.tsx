import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { ShieldCheck } from "lucide-react";

import { appName, docsRoute } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
          <span className="bg-fd-primary text-fd-primary-foreground inline-flex size-6 items-center justify-center rounded-md">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
          </span>
          <span>{appName}</span>
        </span>
      ),
    },
  };
}

export function homeOptions(): BaseLayoutProps {
  return {
    ...baseOptions(),
    links: [
      {
        text: "文档",
        url: docsRoute,
        active: "url",
      },
      {
        text: "快速开始",
        url: `${docsRoute}/getting-started`,
      },
      {
        text: "架构决策",
        url: `${docsRoute}/architecture`,
      },
      {
        text: "部署指南",
        url: `${docsRoute}/deployment`,
      },
    ],
  };
}
